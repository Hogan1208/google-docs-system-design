/* Module 06 — The database at every stage (S0 → S5): ERDs, DDL, sample rows, queries, sizes, migrations */
(function () {
  const { c, sim } = CA;
  const esc = c.esc;

  /* ================================================================== */
  /* Running example                                                     */
  /* ================================================================== */
  const DOC = '7f3a9c2e-4b1d-4e8a-9f60-2c51d0e8a7b3';
  const DS = '7f3a…a7b3';
  const U = {
    42: { n: 'Alice', e: 'alice@acme.com', cid: 'c-alice-1', sid: 's-a1', col: '#60a5fa' },
    77: { n: 'Bob', e: 'bob@acme.com', cid: 'c-bob-1', sid: 's-b1', col: '#22c55e' },
    105: { n: 'Carol', e: 'carol@acme.com', cid: 'c-carol-1', sid: 's-c1', col: '#f97316' },
  };
  const STAGES = [
    { k: 'S0', name: 'One server, "Save" button', docs: '1 K', ops: '—', w: '~2 saves/s' },
    { k: 'S1', name: 'Real-time collab on one box', docs: '100 K', ops: '~3.6 GB/day', w: '1 K ops/s' },
    { k: 'S2', name: 'Many collab servers, one owner per doc', docs: '20 M', ops: '~110 GB/day', w: '30 K ops/s' },
    { k: 'S3', name: 'Split storage by shape', docs: '500 M', ops: '~1.5 TB/day', w: '400 K ops/s' },
    { k: 'S4', name: 'Connections ≠ compute, hot docs, tiering', docs: '5 B', ops: '~15 TB/day', w: '4 M ops/s' },
    { k: 'S5', name: 'Global: home regions, cells, Spanner', docs: '20 B+', ops: '~55 TB/day', w: '15 M ops/s' },
  ];
  const DBS = {
    pg: ['🐘 Postgres', '#3b82f6'],
    redis: ['🟥 Redis', '#ef4444'],
    citus: ['🧩 Sharded SQL', '#6366f1'],
    ud: ['👤 user_docs', '#8b5cf6'],
    bt: ['🌾 Bigtable', '#22c55e'],
    gcs: ['🪣 GCS', '#eab308'],
    authz: ['🔐 Authz', '#14b8a6'],
    kafka: ['📨 Kafka', '#a78bfa'],
    es: ['🔎 Elastic', '#f97316'],
    cache: ['⚡ Cache', '#f43f5e'],
    route: ['🧭 Routing', '#06b6d4'],
    sp: ['🌐 Spanner', '#38bdf8'],
    bt2: ['🌾 Backup region', '#4d7c0f'],
    app: ['🖥️ Server', '#94a3b8'],
    na: ['⛔ n/a', '#64748b'],
  };

  /* ================================================================== */
  /* Tiny OT for the running example (insert / delete)                   */
  /* ================================================================== */
  const opJSON = (o) => {
    const parts = [];
    if (o.pos > 0) parts.push({ r: o.pos });
    if (o.ins != null) parts.push({ i: o.ins });
    else parts.push({ d: o.del });
    return JSON.stringify(parts);
  };
  const applyOp = (t, o) => (o.ins != null ? t.slice(0, o.pos) + o.ins + t.slice(o.pos) : t.slice(0, o.pos) + t.slice(o.pos + o.del));
  const transform = (o, against) => {
    // only needed for: o = delete, against = insert
    const r = Object.assign({}, o);
    if (against.ins != null && against.pos <= o.pos) r.pos += against.ins.length;
    return r;
  };
  const pickDelete = (t) => {
    for (const w of [' draft', ' plan']) {
      const i = t.indexOf(w);
      if (i >= 0) return { pos: i, del: w.length, txt: w };
    }
    const i = t.lastIndexOf(' ');
    if (i > 0) return { pos: i, del: t.length - i, txt: t.slice(i) };
    return null;
  };
  const SNIPS = ['Hi ', ' for Q3', ' (v2)', ' ✓', ' — ship it'];
  const trunc = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  const pad20 = (n) => String(n).padStart(20, '0');
  const clockStr = (sec) => {
    const t = 9 * 3600 + 14 * 60 + sec;
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    return [h, m, s].map((x) => String(x).padStart(2, '0')).join(':');
  };

  /* ================================================================== */
  /* State machine: one doc co-edited by Alice, Bob, Carol               */
  /* ================================================================== */
  function freshState(stage) {
    const t0 = 'Launch plan draft';
    return {
      stage, clock: 0, text: t0, prevText: t0, head: 1, snapRev: 0, epoch: 42, owner: 'collab-3',
      ops: [{ rev: 1, a: 42, cid: 'c-alice-1', seq: 1, o: { pos: 0, ins: t0 }, t: 0, ep: 42 }],
      snaps: [{ rev: 0, text: '', t: 0 }],
      acl: [{ pid: '42', role: 'owner' }, { pid: '77', role: 'editor' }],
      comments: [], recent: { 42: 0, 77: 0 }, userDocs: { 42: { role: 'owner', at: 0 }, 77: { role: 'editor', at: 0 } },
      outbox: [], outboxId: 9001, kafka: [], kOff: { 'doc-changes': 88412, 'acl-changes': 3120, 'comment-events': 1207, notifications: 5530 },
      es: { rev: 1, text: t0, acl: ['user:42', 'user:77'], t: 0 },
      gcs: [], cache: [], seq: { 42: 1, 77: 0, 105: 0 }, lastOp: null, lastAction: null, aliceN: 0,
      s0: { version: 1, content: t0, updated: 0, check: false, alice: { text: t0, v: 1, base: t0 }, bob: { text: t0, v: 1, base: t0 } },
      replRev: 1, pending: [], fresh: {}, log: [], banner: null,
    };
  }
  const roleOf = (s, uid) => {
    const a = s.acl.find((x) => x.pid === String(uid));
    return a ? a.role : null;
  };
  const RANK = { viewer: 1, commenter: 2, editor: 3, owner: 4 };

  function exec(s, act) {
    const st = s.stage;
    const L = (db, txt, kind) => s.log.push({ db, txt, kind: kind || 'w', t: s.clock });
    const F = (view, key, type) => {
      (s.fresh[view] = s.fresh[view] || {})[key] = type || 'ins';
    };
    const later = (fn) => s.pending.push(fn);
    s.fresh = {};
    s.banner = null;
    s.clock += act === 'alice' || act === 'bob' ? 2 : 4;
    const now = clockStr(s.clock);
    const ts = `'2026-11-30 ${now}'`;

    /* ---------- S0: whole-document saves, two stale tabs ---------- */
    if (st === 0) {
      const S0 = s.s0;
      const save = (uid, who) => {
        const cl = S0[who];
        L('app', `${U[uid].n}'s tab autosaves → PUT /docs/1001 {content: "${trunc(cl.text, 30)}", version: ${cl.v}}`, 'n');
        if (S0.check && cl.v !== S0.version) {
          L('pg', `UPDATE documents SET content = $1, version = version + 1, updated_at = now()\n WHERE id = 1001 AND version = ${cl.v};   -- 0 rows (row is at version ${S0.version})`, 'x');
          L('app', `409 Conflict → "${U[uid].n}, someone else edited this doc. Reload?" — not collaboration, just a nicer failure`, 'x');
          s.banner = { tone: 'warn', html: `409 Conflict for ${U[uid].n}: the optimistic <code>version</code> check refused the stale save. Press <b>${'Bob reloads'}</b> (open) to fetch the latest copy.` };
          return false;
        }
        const clobber = S0.content !== cl.base;
        L('pg', `UPDATE documents SET content = '${trunc(cl.text, 28)}', version = version + 1, updated_at = now()\n WHERE id = 1001${S0.check ? ` AND version = ${cl.v}` : ''};   -- 1 row, rewrites the whole ~30 KB row`);
        if (clobber) {
          L('app', `LOST UPDATE: server had "${trunc(S0.content, 26)}" — ${uid === 42 ? 'Bob' : 'Alice'}'s edit is silently overwritten (last writer wins)`, 'x');
          s.banner = { tone: 'bad', html: `Lost update! ${U[uid].n}'s tab saved a stale copy and silently erased the other person's edit. Turn on the <b>version check</b> to turn this into a 409 instead.` };
        }
        S0.content = cl.text;
        S0.version += 1;
        S0.updated = s.clock;
        cl.v = S0.version;
        cl.base = cl.text;
        F('documents', '1001', 'upd');
        return true;
      };
      if (act === 'alice') {
        const n = s.aliceN++;
        const sn = SNIPS[n % SNIPS.length];
        const pos = n === 0 ? 0 : S0.alice.text.length;
        S0.alice.text = applyOp(S0.alice.text, { pos, ins: sn });
        L('app', `Alice types "${sn}" in her textarea (only her tab sees it)`, 'n');
        save(42, 'alice');
      } else if (act === 'bob') {
        const d = pickDelete(S0.bob.text);
        if (!d) { L('app', 'Bob has no word left to delete', 'n'); return; }
        S0.bob.text = applyOp(S0.bob.text, d);
        L('app', `Bob deletes "${d.txt.trim()}" in HIS copy (loaded at version ${S0.bob.v} — he never saw later saves)`, 'n');
        save(77, 'bob');
      } else if (act === 'open') {
        L('pg', `SELECT id, title, content, version FROM documents WHERE id = 1001;   -- PK lookup, ~30 KB`, 'r');
        S0.bob.text = S0.content; S0.bob.v = S0.version; S0.bob.base = S0.content;
        L('app', `Bob's tab now has version ${S0.version}. Alice's tab is still at version ${S0.alice.v}.`, 'n');
      } else if (act === 'retry') {
        L('app', 'Bob\'s autosave times out and retries the same PUT', 'n');
        L('pg', `UPDATE documents SET content = '${trunc(S0.bob.text, 22)}', version = version + 1 WHERE id = 1001;   -- idempotent only if nobody saved in between`);
        if (S0.content !== S0.bob.text) {
          L('app', 'Someone saved in between → the retry clobbers it again', 'x');
          S0.content = S0.bob.text; S0.version++; F('documents', '1001', 'upd');
        }
      } else {
        const why = { share: 'S0 has no ACL table — access = "owner_id = me". Sharing arrives with doc_acl in S1.', comment: 'No comments table in S0 (added in S2).', snap: 'The row IS the snapshot — every save rewrites all ~30 KB.', zombie: 'One server, no ownership, no epochs — fencing arrives in S2.' }[act];
        L('na', why, 'n');
      }
      return;
    }

    /* ---------- S1+: op log ---------- */
    const pgish = st <= 2;
    const fencing = st >= 2;
    const commitOp = (uid, o, baseRev, note) => {
      const u = U[uid];
      const seq = ++s.seq[uid];
      const rev = s.head + 1;
      s.prevText = s.text;
      s.text = applyOp(s.text, o);
      s.head = rev;
      const row = { rev, a: uid, cid: u.cid, seq, o, t: s.clock, ep: s.epoch };
      s.ops.push(row);
      s.lastOp = { uid, o, seq, rev };
      const oj = opJSON(o);
      L('app', `${s.owner} (OT engine) receives ${u.n}'s op ${oj} base_rev=${baseRev}${note ? ' — ' + note : ''} → assigns rev ${rev}`, 'n');
      if (pgish) {
        const tbl = st === 2 ? 'doc_operations /* → partition p07 */' : 'doc_operations';
        L('pg', `BEGIN;\nINSERT INTO ${tbl} (doc_id, rev, author_id, client_id, client_seq, op)\n  VALUES ('${DS}', ${rev}, ${uid}, '${u.cid}', ${seq}, '${oj}');\nUPDATE documents SET head_rev = ${rev}, updated_at = now()\n  WHERE id = '${DS}' AND head_rev = ${rev - 1}${fencing ? ` AND owner_epoch = ${s.epoch}` : ''};   -- 1 row ✓\nCOMMIT;   -- fsync${st === 2 ? ' + sync standby' : ''} → ack {rev: ${rev}}`);
        F('doc_operations', rev, 'ins');
        F('documents', DOC, 'upd');
        if (st === 2) {
          L('redis', `HSET presence:{${DS}} ${u.sid} '{"u":${uid},"cursor":${o.pos + (o.ins ? o.ins.length : 0)}}'   EXPIRE 30`);
          F('redis', 'presence', 'upd');
        }
      } else {
        const region = st === 5 ? ' (europe-west1, 3-zone quorum)' : '';
        L('bt', `MutateRow doc_ops "${DS}#${pad20(rev)}"${region}\n  o:author=${uid} o:client_id=${u.cid} o:client_seq=${seq} o:op=<${oj.length} B> (cell ts = epoch ${s.epoch})`);
        L('bt', `CheckAndMutateRow doc_ops "${DS}#head"\n  IF h:state == "e=${s.epoch}|rev=${rev - 1}" THEN SET h:state = "e=${s.epoch}|rev=${rev}"   → matched=true ✓ ack {rev: ${rev}}`);
        F('doc_ops', rev, 'ins');
        F('doc_ops', 'head', 'upd');
        if (st === 3) { L('redis', `HSET presence:{${DS}} ${u.sid} '{"u":${uid},"cursor":${o.pos}}'`); F('redis', 'presence', 'upd'); }
        if (st >= 4) L('app', `Edge gateway → broadcast tier fans rev ${rev} to all sockets on this doc (presence coalesced ≤ 10/s/user)`, 'n');
        const off = s.kOff['doc-changes']++;
        later(() => {
          s.kafka.push({ topic: 'doc-changes', off, key: DS, val: `{rev:${rev},author:${uid}}` });
          F('kafka', 'doc-changes:' + off, 'ins');
          L('kafka', `doc-changes[p=${sim.fnv1a(DOC) % 256}] offset ${off} key=${DS} {rev:${rev}} (published after commit; consumers dedupe by rev)`, 'a');
        });
        if (st === 5) {
          later(() => {
            s.replRev = s.head;
            F('bt2', rev, 'ins');
            L('bt2', `async replication → europe-north1 now at rev ${s.head} (lag ≈ 0.4–2 s = the RPO for a full-region loss)`, 'a');
          });
        }
      }
      s.recent[uid] = s.clock;
      L('app', `broadcast rev ${rev} to the other open sessions; they transform pending ops against it`, 'n');
    };

    const needEditAccess = (uid) => {
      const r = roleOf(s, uid);
      return r && RANK[r] >= RANK.editor;
    };

    if (act === 'alice') {
      const n = s.aliceN++;
      const sn = SNIPS[n % SNIPS.length];
      const pos = n === 0 ? 0 : s.text.length;
      commitOp(42, { pos, ins: sn }, s.head, `Alice typed "${sn}" (local echo 0 ms)`);
    } else if (act === 'bob') {
      if (!needEditAccess(77)) { L('app', 'Bob is not an editor', 'x'); return; }
      const concurrent = s.lastAction === 'alice' && s.lastOp && s.lastOp.uid === 42;
      const baseText = concurrent ? s.prevText : s.text;
      const d = pickDelete(baseText);
      if (!d) { L('app', 'Nothing left for Bob to delete — press Reset', 'n'); return; }
      const o = { pos: d.pos, del: d.del };
      if (concurrent) {
        const t = transform(o, s.lastOp.o);
        commitOp(77, t, s.head - 1, `concurrent with Alice's rev ${s.head}: transformed ${opJSON(o)} → ${opJSON(t)}`);
      } else commitOp(77, o, s.head, `Bob deleted "${d.txt.trim()}"`);
    } else if (act === 'retry') {
      const lo = s.lastOp;
      if (!lo) { L('app', 'No op to retry yet — type something first', 'n'); return; }
      const u = U[lo.uid];
      L('app', `${u.n}'s socket dropped before the ack arrived → client resends (client_id=${u.cid}, client_seq=${lo.seq})`, 'n');
      if (pgish) {
        L('app', `OT engine dedupe map: last_seq[${u.cid}] = ${lo.seq} ≥ ${lo.seq} → duplicate, re-ack {rev: ${lo.rev}} — no new row`, 'n');
        L('pg', `-- backstop if the dedupe map was lost (restart):\nINSERT INTO doc_operations (...) VALUES ('${DS}', ${s.head + 1}, ${lo.uid}, '${u.cid}', ${lo.seq}, ...)\n  → ERROR 23505 unique_violation (doc_id, client_id, client_seq)  → SELECT rev … → re-ack ${lo.rev}`, 'x');
      } else {
        L('app', `owner rebuilt last_seq per client from the tail it replayed on load (o:client_seq is in every row) → duplicate → re-ack {rev: ${lo.rev}}`, 'n');
        L('bt', `(no write) — Bigtable has no UNIQUE constraint; idempotency lives in the owner's dedupe map, rebuilt from the op tail after failover`, 'r');
      }
    } else if (act === 'open') {
      const r = roleOf(s, 105);
      if (st === 1) {
        L('pg', `SELECT role FROM doc_acl WHERE doc_id = '${DS}'\n  AND ((principal_type = 'user' AND principal_id = '105') OR principal_type = 'anyone');   -- PK prefix`, r ? 'r' : 'x');
      } else if (st === 2) {
        L('redis', `GET doc:owner:{${DS}}   → "${s.owner}|epoch=${s.epoch}"   (route Carol's socket to the owner)`, 'r');
        L('pg', `SELECT role FROM doc_acl WHERE doc_id = '${DS}' AND principal_type = 'user' AND principal_id = '105';   -- replica OK? NO: use primary for ACL`, r ? 'r' : 'x');
      } else if (st === 3) {
        L('authz', `Check(doc:${DS}#viewer @ user:105, zookie=latest)   → ${r ? 'ALLOWED (via ' + r + ' ⊇ viewer)' : 'DENIED'}`, r ? 'r' : 'x');
      } else if (st === 4) {
        const hit = s.cache.find((x) => x.k === `acl:${DS}:105`);
        if (hit && hit.v === (r || 'none')) L('cache', `GET acl:${DS}:105 → "${hit.v}" (hit, TTL 60 s)`, 'r');
        else {
          L('cache', `GET acl:${DS}:105 → miss`, 'r');
          L('authz', `Check(doc:${DS}#viewer @ user:105) → ${r ? 'ALLOWED' : 'DENIED'}`, r ? 'r' : 'x');
          s.cache = s.cache.filter((x) => x.k !== `acl:${DS}:105`);
          s.cache.push({ k: `acl:${DS}:105`, v: r || 'none', ttl: r ? '60 s' : '10 s (negative)' });
          L('cache', `SET acl:${DS}:105 "${r || 'none'}" EX ${r ? 60 : 10}`, 'w');
          F('cache', `acl:${DS}:105`, 'ins');
        }
        L('route', `SELECT session_server, epoch FROM doc_routes WHERE doc_id = '${DS}'   → ${s.owner}, epoch ${s.epoch} (strong read)`, 'r');
      } else {
        L('sp', `Authz Check on Spanner tuples (local read replica, zookie ≤ replica ts) → ${r ? 'ALLOWED' : 'DENIED'}`, r ? 'r' : 'x');
        L('sp', `SELECT HomeRegion, CellId FROM Documents WHERE DocId = '${DS}'   → europe-west1, eu-w1-c3`, 'r');
        L('app', 'Carol is in us-east4: edge gateway terminates TLS locally, forwards the session to europe-west1 (+~85 ms RTT per op round trip)', 'n');
      }
      if (!r) {
        L('app', '403 Forbidden — Carol has no access. Press "Share with Carol" first.', 'x');
        s.banner = { tone: 'bad', html: 'Carol got <b>403</b>: nothing in the ACL grants her access. Share the doc with her, then open again.' };
        return;
      }
      const tail = s.ops.filter((o) => o.rev > s.snapRev).length;
      if (pgish) {
        L('pg', `SELECT rev, content FROM doc_snapshots WHERE doc_id = '${DS}' ORDER BY rev DESC LIMIT 1;   → rev ${s.snapRev}`, 'r');
        L('pg', `SELECT rev, op FROM doc_operations WHERE doc_id = '${DS}' AND rev > ${s.snapRev} ORDER BY rev;   → ${tail} rows (PK range scan)`, 'r');
      } else {
        if (st === 5) L('sp', `SELECT Rev, ObjectKey FROM Snapshots WHERE DocId = '${DS}' ORDER BY Rev DESC LIMIT 1   (interleaved → same split as Documents)`, 'r');
        else L('citus', `SELECT rev, object_key FROM snapshots WHERE doc_id = '${DS}' ORDER BY rev DESC LIMIT 1;   → routed to 1 of ${st === 3 ? 64 : 256} shards`, 'r');
        const snapKey = `gs://snapshots/${DS}/${s.snapRev}.pb.zst`;
        if (st >= 4) L('cache', `GET snap:${DS} → ${s.snapRev > 0 ? 'hit (rev ' + s.snapRev + ')' : 'miss → GCS'}`, 'r');
        if (!(st >= 4 && s.snapRev > 0)) L('gcs', `GET ${snapKey}${s.snapRev === 0 ? ' (empty doc model)' : ''}`, 'r');
        L('bt', `ReadRows doc_ops range ["${DS}#${pad20(s.snapRev + 1)}", "${DS}#head")   → ${tail} rows, 1 contiguous scan`, 'r');
      }
      L('app', `Carol's editor = snapshot@${s.snapRev} + ${tail} ops = rev ${s.head}. Join the live session at rev ${s.head}.`, 'n');
      s.recent[105] = s.clock;
      if (st === 2) {
        L('pg', `INSERT INTO user_recent_docs (user_id, doc_id, last_opened_at) VALUES (105, '${DS}', now())\n  ON CONFLICT (user_id, doc_id) DO UPDATE SET last_opened_at = excluded.last_opened_at;`);
        L('redis', `HSET presence:{${DS}} s-c1 '{"u":105,"cursor":0}'   EXPIRE 30`);
        F('user_recent_docs', '105', 'upd'); F('redis', 'presence', 'upd');
      } else if (st >= 3) {
        s.userDocs[105] = Object.assign(s.userDocs[105] || { role: r }, { at: s.clock });
        if (st === 5) L('sp', `UPDATE UserDocs SET LastOpenedAt = PENDING_COMMIT_TIMESTAMP() WHERE UserId = 105 AND DocId = '${DS}'`);
        else L('ud', `UPDATE user_docs SET last_opened_at = now() WHERE user_id = 105 AND doc_id = '${DS}';   -- user shard ${sim.fnv1a('105') % 16}/16, written directly (read-your-writes for "Recent")`);
        F('user_docs', '105', 'upd');
      }
    } else if (act === 'share') {
      const cur = roleOf(s, 105);
      const role = cur === 'commenter' ? 'editor' : 'commenter';
      if (cur === 'editor') { L('app', 'Carol is already an editor', 'n'); return; }
      const upd = !!cur;
      if (cur) s.acl.find((x) => x.pid === '105').role = role;
      else s.acl.push({ pid: '105', role });
      L('app', `Alice (owner) shares with carol@acme.com as ${role}. Server checks Alice ⊇ owner first.`, 'n');
      if (pgish) {
        L('pg', upd
          ? `UPDATE doc_acl SET role = '${role}' WHERE doc_id = '${DS}' AND principal_type = 'user' AND principal_id = '105';`
          : `INSERT INTO doc_acl (doc_id, principal_type, principal_id, role) VALUES ('${DS}', 'user', '105', '${role}');`);
        F('doc_acl', '105', upd ? 'upd' : 'ins');
        if (st === 2) L('app', 'Carol\'s "Shared with me" = SELECT … FROM doc_acl WHERE principal_id = \'105\' (needs index doc_acl_by_principal)', 'n');
      } else if (st <= 4) {
        const z = 'zk_' + (0x5f3a + s.clock).toString(16);
        L('authz', `Write(+ doc:${DS}#${role}@user:105${upd ? ', - doc:' + DS + '#commenter@user:105' : ''})   → zookie ${z}`);
        F('tuples', '105', upd ? 'upd' : 'ins');
        const id = s.outboxId++;
        L('citus', `BEGIN;  -- doc shard ${sim.fnv1a(DOC) % (st === 3 ? 64 : 256)}\n${upd ? `UPDATE doc_acl SET role='${role}' WHERE doc_id='${DS}' AND principal_id='105';` : `INSERT INTO doc_acl VALUES ('${DS}','user','105','${role}');`}\nINSERT INTO outbox (id, aggregate_id, type, payload) VALUES (${id}, '${DS}', 'acl.granted', '{"user":105,"role":"${role}","zookie":"${z}"}');\nCOMMIT;`);
        F('doc_acl', '105', upd ? 'upd' : 'ins');
        s.outbox.push({ id, type: 'acl.granted', payload: `{user:105, role:${role}}`, t: s.clock });
        F('outbox', id, 'ins');
        if (st === 4) {
          s.cache = s.cache.filter((x) => x.k !== `acl:${DS}:105`);
          L('cache', `DEL acl:${DS}:105   -- or Carol keeps a cached "none" for its TTL (negative-cache trap)`);
        }
        const off = s.kOff['acl-changes']++;
        const noff = s.kOff.notifications++;
        later(() => {
          L('kafka', `outbox relay → acl-changes offset ${off} {doc:${DS}, user:105, ${role}}`, 'a');
          s.kafka.push({ topic: 'acl-changes', off, key: DS, val: `{user:105,role:${role}}` });
          F('kafka', 'acl-changes:' + off, 'ins');
          s.userDocs[105] = { role, at: (s.userDocs[105] || {}).at || null };
          L('ud', `projector: INSERT INTO user_docs (user_id, doc_id, role, title, owner_name) VALUES (105, '${DS}', '${role}', 'Q3 Launch Plan', 'Alice') ON CONFLICT DO UPDATE …`, 'a');
          F('user_docs', '105', upd ? 'upd' : 'ins');
          if (!s.es.acl.includes('user:105')) s.es.acl.push('user:105');
          L('es', `indexer: POST docs/_update/${DS} {acl_principals: [..., "user:105"]}`, 'a');
          F('es', DOC, 'upd');
          s.kafka.push({ topic: 'notifications', off: noff, key: '105', val: '{share email}' });
          F('kafka', 'notifications:' + noff, 'ins');
          L('kafka', `notifications offset ${noff} → email "Alice shared Q3 Launch Plan with you"`, 'a');
        });
      } else {
        L('sp', `BEGIN RW TXN;\nINSERT OR UPDATE RelationTuples (Namespace, ObjectId, Relation, Subject) VALUES ('doc', '${DS}', '${role}', 'user:105');\nINSERT OR UPDATE UserDocs (UserId, DocId, Role, Title, OwnerName) VALUES (105, '${DS}', '${role}', 'Q3 Launch Plan', 'Alice');\nCOMMIT;   → commit_ts = zookie (TrueTime). One txn across splits: no dual write.`);
        F('tuples', '105', upd ? 'upd' : 'ins');
        s.userDocs[105] = { role, at: (s.userDocs[105] || {}).at || null };
        F('user_docs', '105', upd ? 'upd' : 'ins');
        if (!s.es.acl.includes('user:105')) s.es.acl.push('user:105');
        const noff = s.kOff.notifications++;
        later(() => {
          L('kafka', `Spanner change stream → notifications offset ${noff}; search indexer adds user:105 to acl_principals`, 'a');
          s.kafka.push({ topic: 'notifications', off: noff, key: '105', val: '{share email}' });
          F('kafka', 'notifications:' + noff, 'ins');
          F('es', DOC, 'upd');
        });
      }
    } else if (act === 'comment') {
      if (st === 1) { L('na', 'The S1 schema has no comments table — it arrives in S2.', 'n'); return; }
      const r = roleOf(s, 105);
      if (!r || RANK[r] < RANK.commenter) {
        L(st >= 5 ? 'sp' : st >= 3 ? 'authz' : 'pg', `ACL check: user 105 ⊇ commenter on ${DS}? → ${r || 'no role'} → DENIED`, 'x');
        s.banner = { tone: 'bad', html: 'Carol cannot comment: she needs at least <b>commenter</b>. Share with her first.' };
        return;
      }
      const id = 'c' + (s.comments.length + 1) + '-' + (0xa1 + s.comments.length).toString(16);
      const word = s.text.indexOf('plan') >= 0 ? 'plan' : s.text.split(' ')[0];
      const st0 = Math.max(0, s.text.indexOf(word));
      const anchor = `{"start_rev":${s.head},"start":${st0},"end":${st0 + word.length}}`;
      const body = ['Is the Q3 date fixed?', 'Can we add metrics?', 'LGTM 👍'][s.comments.length % 3];
      s.comments.push({ id, a: 105, anchor, body, t: s.clock });
      if (st === 2) {
        L('pg', `INSERT INTO comments (id, doc_id, parent_id, author_id, anchor, body)\n  VALUES ('${id}', '${DS}', NULL, 105, '${anchor}', '${body}');   -- primary`);
        F('comments', id, 'ins');
        L('app', 'Anchor is (start_rev, offsets); readers re-map it through ops after start_rev so it survives edits', 'n');
      } else if (st <= 4) {
        const oid = s.outboxId++;
        if (st === 4) L('citus', `UPDATE quotas SET used = used + 1 WHERE principal = 'user:105' AND resource = 'comments' AND window_start = '2026-11-30 09:14' AND used < 60;   -- rate limit`);
        L('citus', `BEGIN;  -- same shard as the doc (co-located by doc_id)\nINSERT INTO comments (id, doc_id, author_id, anchor, body) VALUES ('${id}', '${DS}', 105, '${anchor}', '${body}');\nINSERT INTO outbox (id, aggregate_id, type, payload) VALUES (${oid}, '${DS}', 'comment.created', '{"comment":"${id}"}');\nCOMMIT;`);
        F('comments', id, 'ins');
        s.outbox.push({ id: oid, type: 'comment.created', payload: `{comment:${id}}`, t: s.clock });
        F('outbox', oid, 'ins');
        const off = s.kOff['comment-events']++;
        const noff = s.kOff.notifications++;
        later(() => {
          L('kafka', `relay → comment-events offset ${off}; notifier → notifications offset ${noff} (email Alice, deduped by comment id)`, 'a');
          s.kafka.push({ topic: 'comment-events', off, key: DS, val: `{${id}}` });
          s.kafka.push({ topic: 'notifications', off: noff, key: '42', val: '{comment email}' });
          F('kafka', 'comment-events:' + off, 'ins');
          F('kafka', 'notifications:' + noff, 'ins');
        });
      } else {
        L('sp', `INSERT INTO Comments (DocId, CommentId, AuthorId, Anchor, Body, CreatedAt)\n  VALUES ('${DS}', '${id}', 105, JSON '${anchor}', '${body}', PENDING_COMMIT_TIMESTAMP());   -- interleaved under Documents('${DS}')`);
        F('comments', id, 'ins');
        const noff = s.kOff.notifications++;
        later(() => {
          L('kafka', `Spanner change stream (Comments) → notifications offset ${noff} → email Alice`, 'a');
          s.kafka.push({ topic: 'notifications', off: noff, key: '42', val: '{comment email}' });
          F('kafka', 'notifications:' + noff, 'ins');
        });
      }
    } else if (act === 'snap') {
      if (s.snapRev === s.head) { L('app', `Snapshot already at rev ${s.head} — type something first`, 'n'); return; }
      const rev = s.head;
      s.snaps.push({ rev, text: s.text, t: s.clock });
      s.snapRev = rev;
      L('app', `snapshotter: 500 ops or 60 s idle reached (forced here) → serialize doc model @ rev ${rev}`, 'n');
      if (pgish) {
        L('pg', `INSERT INTO doc_snapshots (doc_id, rev, content) VALUES ('${DS}', ${rev}, '{"text":"${trunc(s.text, 20)}"}');\nUPDATE documents SET snapshot_rev = ${rev} WHERE id = '${DS}' AND snapshot_rev < ${rev};`);
        F('doc_snapshots', rev, 'ins'); F('documents', DOC, 'upd');
        if (s.snaps.length > 3) {
          const old = s.snaps.shift();
          L('pg', `DELETE FROM doc_snapshots WHERE doc_id = '${DS}' AND rev = ${old.rev};   -- keep latest 2 + named versions`);
        }
      } else {
        const key = `gs://snapshots/${DS}/${rev}.pb.zst`;
        s.gcs.push({ k: key, b: 9000 + s.text.length * 3 });
        F('gcs', key, 'ins');
        L('gcs', `PUT ${key}  (~40 KB compressed; ifGenerationMatch=0 → never overwrite)`);
        if (st === 5) L('sp', `INSERT INTO Snapshots (DocId, Rev, ObjectKey, Bytes) VALUES ('${DS}', ${rev}, '${key}', 40960);   -- interleaved`);
        else L('citus', `INSERT INTO snapshots (doc_id, rev, object_key, bytes) VALUES ('${DS}', ${rev}, '${key}', 40960);\nUPDATE documents SET snapshot_rev = ${rev} WHERE id = '${DS}';   -- pointer AFTER the object exists`);
        F('snapshots', rev, 'ins');
        if (st >= 4) {
          s.cache = s.cache.filter((x) => x.k !== 'snap:' + DS);
          s.cache.push({ k: 'snap:' + DS, v: 'rev ' + rev + ' (40 KB)', ttl: '10 min' });
          L('cache', `SET snap:${DS} <bytes> EX 600   -- recent-snapshot cache`);
          F('cache', 'snap:' + DS, 'ins');
        }
        later(() => {
          s.es.rev = rev; s.es.text = s.text; s.es.t = s.clock;
          L('es', `indexer (debounced ~30 s/doc): PUT docs/_doc/${DS} {title, body @rev ${rev}, acl_principals, updated_at}`, 'a');
          F('es', DOC, 'upd');
        });
      }
    } else if (act === 'zombie') {
      if (st === 1) { L('na', 'One box, no ownership hand-offs — a stale owner cannot exist yet. Fencing arrives in S2.', 'n'); return; }
      const z = s.epoch - 1;
      L('app', `collab-5 was paused by a 15 s GC; its lease (epoch ${z}) expired and ${s.owner} took over with epoch ${s.epoch}. collab-5 wakes up and commits rev ${s.head + 1}:`, 'n');
      if (pgish) {
        L('pg', `BEGIN;\nINSERT INTO doc_operations (...) VALUES ('${DS}', ${s.head + 1}, 77, 'c-bob-1', 99, '[{"d":4}]');\nUPDATE documents SET head_rev = ${s.head + 1}\n  WHERE id = '${DS}' AND head_rev = ${s.head} AND owner_epoch = ${z};   -- 0 rows ✗ (epoch is ${s.epoch})\nROLLBACK;   -- the op row disappears with the txn`, 'x');
      } else {
        L('bt', `MutateRow doc_ops "${DS}#${pad20(s.head + 1)}" (cell ts = ${z})   -- harmless: a newer epoch's cell (ts ${s.epoch}) wins on read`, 'x');
        L('bt', `CheckAndMutateRow "${DS}#head" IF h:state == "e=${z}|rev=${s.head}"   → matched=false ✗ (state is e=${s.epoch}|rev=${s.head})`, 'x');
      }
      L('app', `collab-5 never acks, drops the doc and tells its clients to reconnect → they resync to ${s.owner}`, 'n');
      s.banner = { tone: 'good', html: `Fenced! The stale owner (epoch ${z}) could not commit — the <b>owner epoch</b> in the conditional write rejected it.` };
    }
    s.lastAction = act;
  }
  const flushPending = (s) => {
    const p = s.pending;
    s.pending = [];
    p.forEach((fn) => fn());
  };

  /* ================================================================== */
  /* Views: what the stores look like at each stage                      */
  /* ================================================================== */
  function views(s) {
    const st = s.stage;
    const V = [];
    const add = (id, db, title, cols, rows, extra) => V.push(Object.assign({ id, db, title, cols, rows }, extra || {}));
    const ts = (t) => (t == null ? 'NULL' : '09:' + clockStr(t).slice(3));
    const lastN = (arr, n) => ({ shown: arr.slice(-n), more: Math.max(0, arr.length - n) });
    if (st === 0) {
      add('users', 'pg', 'users', ['id', 'email', 'name'], [42, 77, 105].map((k) => ({ k, c: [k, U[k].e, U[k].n] })));
      add('documents', 'pg', 'documents', ['id', 'owner_id', 'title', 'content', 'version', 'updated_at'],
        [{ k: '1001', c: [1001, 42, 'Q3 Launch Plan', `'${trunc(s.s0.content, 26)}'`, s.s0.version, ts(s.s0.updated)] }]);
      return V;
    }
    const opsV = lastN(s.ops, 6);
    const opRow = (o) => ({ k: o.rev, c: [DS, o.rev, o.a, o.cid, o.seq, trunc(opJSON(o.o), 28), ts(o.t)] });
    const docCols = ['id', 'owner_id', 'title', 'head_rev', 'snapshot_rev'].concat(st >= 2 && st <= 4 ? ['owner_epoch'] : []).concat(['updated_at']);
    const docRow = [DS, 42, 'Q3 Launch Plan', st >= 3 ? s.head + (st === 3 ? ' (hint)' : ' (hint)') : s.head, s.snapRev].concat(st >= 2 && st <= 4 ? [s.epoch] : []).concat([ts(s.ops[s.ops.length - 1].t)]);
    const aclRows = s.acl.map((a) => ({ k: a.pid, c: [DS, 'user', a.pid, a.role] }));
    const comRows = s.comments.map((x) => ({ k: x.id, c: [x.id, DS, x.a, trunc(x.anchor, 30), x.body, 'false'] }));
    if (st <= 2) {
      add('documents', 'pg', 'documents', docCols, [{ k: DOC, c: docRow }]);
      add('doc_operations', 'pg', st === 2 ? 'doc_operations · partition p07 of 16' : 'doc_operations', ['doc_id', 'rev', 'author_id', 'client_id', 'client_seq', 'op', 'created_at'], opsV.shown.map(opRow), { more: opsV.more });
      add('doc_snapshots', 'pg', 'doc_snapshots', ['doc_id', 'rev', 'content'], s.snaps.map((x) => ({ k: x.rev, c: [DS, x.rev, `{"text":"${trunc(x.text, 18)}"}`] })));
      add('doc_acl', 'pg', 'doc_acl', ['doc_id', 'principal_type', 'principal_id', 'role'], aclRows);
      if (st === 2) {
        add('comments', 'pg', 'comments', ['id', 'doc_id', 'author_id', 'anchor', 'body', 'resolved'], comRows, { empty: 'no comments yet' });
        add('user_recent_docs', 'pg', 'user_recent_docs', ['user_id', 'doc_id', 'last_opened_at'], Object.keys(s.recent).map((u) => ({ k: u, c: [u, DS, ts(s.recent[u])] })));
        const pres = Object.keys(s.recent).map((u) => U[u].sid + '→' + U[u].n).join(', ');
        add('redis', 'redis', 'Redis keys', ['key', 'value', 'TTL'], [
          { k: 'owner', c: [`doc:owner:{${DS}}`, `${s.owner}|epoch=${s.epoch}`, 'PX 10000 (renew 3 s)'] },
          { k: 'presence', c: [`presence:{${DS}}`, 'HASH ' + trunc(pres, 34), '30 s'] },
          { k: 'session', c: ['session:s-a1', `{user:42, doc:${DS}}`, '24 h'] },
        ]);
      }
      return V;
    }
    // S3+ shapes
    const shardTitle = st === 5 ? null : `shard ${sim.fnv1a(DOC) % (st === 3 ? 64 : 256)}/${st === 3 ? 64 : 256} (hash(doc_id))`;
    const SQL = st === 5 ? 'sp' : 'citus';
    if (st === 5) {
      add('documents', 'sp', 'Documents (Spanner, global)', ['DocId', 'OwnerId', 'Title', 'HomeRegion', 'CellId', 'SnapshotRev'], [{ k: DOC, c: [DS, 42, 'Q3 Launch Plan', 'europe-west1', 'eu-w1-c3', s.snapRev] }]);
    } else add('documents', 'citus', 'documents · ' + shardTitle, docCols, [{ k: DOC, c: docRow }]);
    if (st < 5) add('doc_acl', 'citus', 'doc_acl (projection)', ['doc_id', 'principal_type', 'principal_id', 'role'], aclRows);
    add('comments', SQL, st === 5 ? 'Comments ↳ INTERLEAVE IN Documents' : 'comments', st === 5 ? ['DocId', 'CommentId', 'AuthorId', 'Anchor', 'Body'] : ['id', 'doc_id', 'author_id', 'anchor', 'body', 'resolved'],
      s.comments.map((x) => ({ k: x.id, c: st === 5 ? [DS, x.id, x.a, trunc(x.anchor, 30), x.body] : [x.id, DS, x.a, trunc(x.anchor, 30), x.body, 'false'] })), { empty: 'no comments yet' });
    add('snapshots', SQL, st === 5 ? 'Snapshots ↳ INTERLEAVE IN Documents' : 'snapshots (pointer rows)', ['doc_id', 'rev', 'object_key', 'bytes'],
      s.snaps.map((x) => ({ k: x.rev, c: [DS, x.rev, x.rev === 0 ? '(empty model)' : `…/${DS}/${x.rev}.pb.zst`, x.rev === 0 ? 0 : 40960] })));
    if (st < 5) add('outbox', 'citus', 'outbox', ['id', 'aggregate_id', 'type', 'payload'], s.outbox.slice(-4).map((x) => ({ k: x.id, c: [x.id, DS, x.type, x.payload] })), { empty: 'empty (relay drains it)' });
    if (st === 4) add('history_chunks', 'citus', 'history_chunks', ['doc_id', 'from_rev', 'to_rev', 'object_key'], [], { empty: 'empty — this doc is < 30 days old; its ops are still hot in Bigtable' });
    const opsB = lastN(s.ops, 5);
    const btRows = opsB.shown.map((o) => ({ k: o.rev, c: [`${DS}#${pad20(o.rev).slice(12)}`, o.a, `${o.cid}/${o.seq}`, trunc(opJSON(o.o), 24), '@' + o.ep] }));
    btRows.push({ k: 'head', c: [`${DS}#head`, '', '', `h:state = e=${s.epoch}|rev=${s.head}`, ''] });
    add('doc_ops', 'bt', st === 5 ? 'doc_ops · europe-west1 (home region, 3 zones)' : st === 4 ? 'doc_ops (hot tier, 30 days)' : 'doc_ops (Bigtable)', ['row key (…#rev)', 'o:author', 'o:client', 'o:op', 'cell ts'], btRows, { more: opsB.more });
    if (st === 5) {
      const rep = s.ops.filter((o) => o.rev <= s.replRev).slice(-3).map((o) => ({ k: o.rev, c: [`${DS}#…${String(o.rev).padStart(4, '0')}`, '✓ replicated'] }));
      if (s.head > s.replRev) rep.push({ k: 'lag', c: [`revs ${s.replRev + 1}…${s.head}`, '⏳ in flight (async)'] });
      add('bt2', 'bt2', 'doc_ops replica · europe-north1 (async)', ['row key', 'status'], rep);
    }
    add('gcs', 'gcs', st === 5 ? 'GCS (dual-region EU bucket)' : 'GCS objects', ['object', 'bytes'], s.gcs.slice(-3).map((g) => ({ k: g.k, c: [trunc(g.k.replace('gs://', ''), 46), '~40 KB'] })), { empty: 'no snapshot objects yet — press Snapshot' });
    const tupleRows = s.acl.map((a) => ({ k: a.pid, c: ['doc', DS, a.role, 'user:' + a.pid] }));
    tupleRows.push({ k: 'parent', c: ['doc', DS, 'parent', 'folder:f9'] });
    add('tuples', st === 5 ? 'sp' : 'authz', st === 5 ? 'RelationTuples (Spanner)' : 'relation tuples (authz service)', ['namespace', 'object_id', 'relation', 'subject'], tupleRows);
    const udRows = Object.keys(s.userDocs).map((u) => ({ k: u, c: [u, DS, s.userDocs[u].role, 'Q3 Launch Plan', ts(s.userDocs[u].at)] }));
    add('user_docs', st === 5 ? 'sp' : 'ud', st === 5 ? 'UserDocs (Spanner, key UserId)' : 'user_docs (sharded by user_id)', ['user_id', 'doc_id', 'role', 'title', 'last_opened_at'], udRows);
    if (st === 3) add('redis', 'redis', 'Redis', ['key', 'value'], [
      { k: 'owner', c: [`doc:owner:{${DS}}`, `${s.owner}|epoch=${s.epoch}`] },
      { k: 'presence', c: [`presence:{${DS}}`, 'HASH ' + Object.keys(s.recent).length + ' sessions'] }]);
    if (st >= 4) add('doc_routes', st === 5 ? 'sp' : 'route', st === 5 ? 'DocRoutes (Spanner)' : 'doc_routes (strongly consistent)', ['doc_id', 'session_server', 'epoch', 'lease_expires_at'],
      [{ k: DOC, c: [DS, st === 5 ? 'ew1-c3-sess-17' : 'sess-17', s.epoch, '09:' + clockStr(s.clock + 10).slice(3)] }]);
    if (st === 4) add('cache', 'cache', 'caches (ACL / metadata / snapshot)', ['key', 'value', 'ttl'], s.cache.map((x) => ({ k: x.k, c: [x.k, x.v, x.ttl] })), { empty: 'cold — open the doc as Carol' });
    const kRows = s.kafka.slice(-4).map((x) => ({ k: x.topic + ':' + x.off, c: [x.topic, x.off, x.key, x.val] }));
    add('kafka', 'kafka', st === 5 ? 'Kafka (europe-west1)' : 'Kafka topics', ['topic', 'offset', 'key', 'value'], kRows, { empty: 'nothing published yet' });
    add('es', 'es', 'Elasticsearch: docs', ['_id', 'body (indexed rev)', 'acl_principals'], [{ k: DOC, c: [DS, `"${trunc(s.es.text, 22)}" @${s.es.rev}`, s.es.acl.join(', ')] }]);
    return V;
  }

  function renderViewsHTML(s, opts) {
    opts = opts || {};
    return views(s).map((v) => {
      const fr = s.fresh[v.id] || {};
      const db = DBS[v.db];
      const rows = v.rows.length
        ? v.rows.map((r) => `<tr class="${fr[r.k] ? 'dx-' + fr[r.k] : ''}">${r.c.map((x) => `<td>${esc(String(x))}</td>`).join('')}</tr>`).join('')
        : `<tr><td colspan="${v.cols.length}" class="dim">${esc(v.empty || '—')}</td></tr>`;
      return `<div class="dx-card" style="--dbc:${db[1]}"><div class="dx-card-h"><span class="dx-db">${db[0]}</span> <b>${esc(v.title)}</b>${v.more ? ` <span class="dim small">(+${v.more} earlier rows)</span>` : ''}</div>
        <div class="dx-tw"><table class="dx-t"><thead><tr>${v.cols.map((x) => `<th>${esc(x)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div></div>`;
    }).join('');
  }
  function renderLogHTML(entries) {
    return entries.map((e) => {
      const db = DBS[e.db] || DBS.app;
      return `<div class="dx-st dx-k-${e.kind}" style="--dbc:${db[1]}"><span class="dx-db">${db[0]}</span>${e.kind === 'a' ? '<span class="pill">async</span>' : ''}<pre>${esc(e.txt)}</pre></div>`;
    }).join('');
  }
  const SCRIPT = ['alice', 'bob', 'share', 'open', 'comment', 'snap'];
  function scripted(stage) {
    const s = freshState(stage);
    (stage === 0 ? ['alice', 'bob', 'open'] : SCRIPT).forEach((a) => {
      exec(s, a);
      flushPending(s);
    });
    s.fresh = {};
    return s;
  }

  /* ================================================================== */
  /* ERD / store-map engine (SVG, diff-highlighted vs previous stage)    */
  /* ================================================================== */
  // column markers: * PK, + new column, - removed column, ~ changed column, > FK
  const T = (n, st, cols, x) => Object.assign({ n, st, cols }, x || {});
  const G = (label, db, tables) => ({ label, db, tables });
  const USERS_COLS = ['*id BIGSERIAL', 'email TEXT UNIQUE', 'name TEXT', 'created_at TIMESTAMPTZ'];
  const ACL_COLS = ['*doc_id UUID', '*principal_type TEXT', '*principal_id TEXT', 'role TEXT'];
  const ERD = [
    { // S0
      cols: [
        [G('Browser tabs', 'app', [T('Alice tab', 'same', ['textarea = the whole doc', 'autosave → PUT /docs/1001']), T('Bob tab', 'same', ['stale copy, loaded at v1', 'autosave → PUT /docs/1001'])])],
        [G('Postgres · 1 VM (same box as the app)', 'pg', [
          T('users', 'same', USERS_COLS),
          T('documents', 'same', ['*id BIGSERIAL', '>owner_id BIGINT → users', 'title TEXT', 'content TEXT (whole doc)', 'version INT', 'updated_at TIMESTAMPTZ'], { idx: 'documents_owner_recent (owner_id, updated_at DESC)' }),
        ])],
      ],
      edges: [['Alice tab', 'documents', 'PUT whole doc'], ['Bob tab', 'documents', 'PUT (clobbers)']],
    },
    { // S1
      cols: [
        [G('Collab server RAM (1 box)', 'app', [T('OT engine per open doc', 'new', ['doc_id → {head_rev, model}', 'pending ops / transform', 'client_id → last_seq (dedupe)', 'WebSockets: Alice, Bob'])])],
        [G('Postgres', 'pg', [
          T('users', 'same', USERS_COLS),
          T('documents', 'changed', ['~*id UUID (was BIGSERIAL)', '>owner_id BIGINT', 'title TEXT', '-content TEXT', '+head_rev BIGINT', '+snapshot_rev BIGINT', '+created_at, deleted_at']),
        ])],
        [G('Postgres (same instance)', 'pg', [
          T('doc_operations', 'new', ['*doc_id UUID', '*rev BIGINT', 'author_id BIGINT', 'client_id TEXT', 'client_seq INT', 'op JSONB', 'created_at'], { idx: 'UNIQUE (doc_id, client_id, client_seq)' }),
          T('doc_snapshots', 'new', ['*doc_id UUID', '*rev BIGINT', 'content JSONB']),
          T('doc_acl', 'new', ACL_COLS, { idx: 'doc_acl_by_principal (principal_type, principal_id)' }),
        ])],
      ],
      edges: [['OT engine per open doc', 'doc_operations', 'append op'], ['OT engine per open doc', 'doc_snapshots', 'every 500 ops']],
    },
    { // S2
      cols: [
        [G('8 collab servers', 'app', [T('collab-1 … collab-8', 'changed', ['one owner per doc (hash ring)', 'renew lease every 3 s', 'commit fenced by epoch'], { v: 'app' })]),
          G('Redis', 'redis', [T('doc:owner:{doc}', 'new', ['"collab-3|epoch=42"', 'SET NX PX 10000'], { v: 'redis' }), T('presence:{doc}', 'new', ['HASH session → {user, cursor}', 'TTL 30 s'], { v: 'redis' }), T('session:{sid}', 'new', ['→ {user, doc}'], { v: 'redis' })])],
        [G('Postgres primary (+2 read replicas)', 'pg', [
          T('documents', 'changed', ['*id UUID', 'owner_id, title', 'head_rev, snapshot_rev', '+owner_epoch BIGINT']),
          T('doc_acl', 'same', ACL_COLS),
          T('doc_snapshots', 'same', ['*doc_id', '*rev', 'content JSONB']),
          T('user_recent_docs', 'new', ['*user_id BIGINT', '*doc_id UUID', 'last_opened_at'], { idx: 'recent_by_user (user_id, last_opened_at DESC)' }),
        ])],
        [G('Postgres primary', 'pg', [
          T('doc_operations', 'changed', ['~PARTITION BY HASH(doc_id) ×16', '*doc_id', '*rev', 'author_id', 'client_id, client_seq', 'op JSONB']),
          T('comments', 'new', ['*id UUID', 'doc_id', 'parent_id', 'author_id', 'anchor JSONB', 'body, resolved'], { idx: 'comments_doc (doc_id, created_at)' }),
          T('doc_revisions', 'new', ['*doc_id', '*rev', 'name', 'created_by, created_at']),
          T('blobs', 'new', ['*id UUID', 'doc_id', 'object_key', 'sha256, bytes, mime']),
        ])],
        [G('Object storage', 'gcs', [T('gs://blobs/', 'new', ['{doc_id}/{sha256}', 'images, embeds'])])],
      ],
      edges: [['collab-1 … collab-8', 'doc:owner:{doc}', 'lease'], ['collab-1 … collab-8', 'documents', 'fenced commit'], ['blobs', 'gs://blobs/', 'object_key']],
    },
    { // S3
      cols: [
        [G('Sharded SQL · 64 shards · key doc_id', 'citus', [
          T('documents', 'changed', ['*id UUID', 'owner_id, title', '~head_rev (now a hint)', 'snapshot_rev']),
          T('doc_acl', 'changed', ['~projection for the share dialog', '*doc_id, *principal', 'role']),
          T('comments', 'same', ['*id', 'doc_id (shard key)', 'anchor, body']),
          T('doc_revisions', 'same', ['*doc_id', '*rev', 'name']),
          T('blobs', 'same', ['*id', 'doc_id', 'object_key']),
          T('snapshots', 'moved', ['*doc_id', '*rev', '+object_key', 'bytes'], { from: 'doc_snapshots (bytes → GCS)' }),
          T('outbox', 'new', ['*id BIGSERIAL', 'aggregate_id', 'type, payload JSONB']),
        ])],
        [G('Bigtable', 'bt', [
          T('doc_ops', 'moved', ['*row {doc_id}#{rev:020}', 'o:author', 'o:client_id, o:client_seq', 'o:op (bytes)', 'o:ts'], { from: 'Postgres doc_operations' }),
          T('{doc_id}#head row', 'new', ['h:state = e={epoch}|rev={head}', 'CheckAndMutate = fencing'], { v: 'doc_ops' }),
        ]), G('GCS', 'gcs', [T('gs://snapshots/', 'moved', ['{doc_id}/{rev}.pb.zst'], { from: 'doc_snapshots.content', v: 'gcs' }), T('gs://blobs/', 'same', ['{doc_id}/{sha256}'], { v: 'gcs' })])],
        [G('User keyspace · key user_id', 'ud', [T('user_docs', 'moved', ['*user_id', '*doc_id', 'role, title', 'owner_name', 'last_opened_at'], { from: 'user_recent_docs' })]),
          G('Authz (Zanzibar-style)', 'authz', [T('relation_tuples', 'moved', ['namespace, object_id', 'relation, subject', 'zookie = snapshot ts'], { from: 'doc_acl (authority)', v: 'tuples' })]),
          G('Redis', 'redis', [T('leases + presence', 'same', ['doc:owner:{doc}', 'presence:{doc}'], { v: 'redis' })])],
        [G('Kafka', 'kafka', [T('doc-changes', 'new', ['key doc_id · 256 parts'], { v: 'kafka' }), T('acl-changes', 'new', ['key doc_id'], { v: 'kafka' }), T('comment-events', 'new', ['key doc_id'], { v: 'kafka' }), T('notifications', 'new', ['key user_id'], { v: 'kafka' })]),
          G('Elasticsearch', 'es', [T('docs index', 'new', ['title, body', 'acl_principals[]', 'owner, updated_at'], { v: 'es' })])],
      ],
      edges: [['outbox', 'doc-changes', 'relay'], ['doc_ops', 'doc-changes', 'publish'], ['snapshots', 'gs://snapshots/', 'pointer'], ['acl-changes', 'user_docs', 'projector'], ['doc-changes', 'docs index', 'indexer']],
    },
    { // S4
      cols: [
        [G('Sharded SQL · 256 shards (resharded)', 'citus', [
          T('documents', 'same', ['*id UUID', 'owner_id, title', 'snapshot_rev']),
          T('doc_acl', 'same', ['*doc_id, *principal', 'role']),
          T('comments', 'same', ['*id', 'doc_id', 'anchor, body']),
          T('snapshots', 'same', ['*doc_id', '*rev', 'object_key']),
          T('history_chunks', 'new', ['*doc_id', '*from_rev', 'to_rev', 'object_key']),
          T('quotas', 'new', ['*principal', '*resource', '*window_start', 'used']),
          T('outbox', 'same', ['*id', 'aggregate_id, type, payload']),
        ])],
        [G('Bigtable · hot tier', 'bt', [
          T('doc_ops', 'changed', ['*{doc_id}#{rev:020}', 'o:author … o:op', '+rows > 30 d deleted after chunking', '+batched head CAS']),
          T('{doc_id}#head row', 'same', ['h:state = e|rev'], { v: 'doc_ops' }),
        ]), G('GCS · cold tier', 'gcs', [T('gs://snapshots/', 'same', ['{doc}/{rev}.pb.zst'], { v: 'gcs' }), T('gs://history/', 'new', ['{doc}/{from}-{to}.ops.zst', 'author × 5-min groups'], { v: 'gcs' })])],
        [G('Routing store (Spanner/etcd-class)', 'route', [T('doc_routes', 'moved', ['*doc_id', 'session_server', 'epoch', 'lease_expires_at'], { from: 'Redis doc:owner' })]),
          G('User keyspace', 'ud', [T('user_docs', 'same', ['*user_id, *doc_id', 'role, title, last_opened'])]),
          G('Authz', 'authz', [T('relation_tuples', 'same', ['ns, object, relation, subject'], { v: 'tuples' })])],
        [G('Caches (per cluster)', 'cache', [T('acl-check cache', 'new', ['acl:{doc}:{user} → role', 'TTL 60 s · negative 10 s'], { v: 'cache' }), T('metadata cache', 'new', ['doc:{id} → title, owner'], { v: 'cache' }), T('snapshot cache', 'new', ['snap:{doc} → bytes, 10 min'], { v: 'cache' })]),
          G('Kafka · Elasticsearch', 'kafka', [T('topics (same 4)', 'same', ['doc-changes … notifications'], { v: 'kafka' }), T('docs index', 'same', ['ACL-filtered search'], { v: 'es' })])],
      ],
      edges: [['doc_ops', 'gs://history/', 'compact > 30 d'], ['history_chunks', 'gs://history/', 'pointer'], ['doc_routes', 'doc_ops', 'epoch']],
    },
    { // S5
      cols: [
        [G('Spanner · global (multi-region)', 'sp', [
          T('Documents', 'moved', ['*DocId STRING(36)', 'OwnerId, Title', '+HomeRegion', '+CellId', 'SnapshotRev'], { from: 'sharded SQL', v: 'documents' }),
          T('Comments', 'moved', ['*DocId, *CommentId', 'Anchor JSON, Body'], { child: 1, v: 'comments' }),
          T('DocRevisions', 'moved', ['*DocId, *Rev', 'Name'], { child: 1 }),
          T('Snapshots', 'moved', ['*DocId, *Rev', 'ObjectKey'], { child: 1, v: 'snapshots' }),
          T('Blobs', 'moved', ['*DocId, *BlobId', 'ObjectKey'], { child: 1 }),
          T('HistoryChunks', 'moved', ['*DocId, *FromRev', 'ToRev, ObjectKey'], { child: 1 }),
        ])],
        [G('Spanner · global', 'sp', [
          T('RelationTuples', 'moved', ['*Namespace, *ObjectId', '*Relation, *Subject', 'commit ts = zookie'], { from: 'authz store', v: 'tuples' }),
          T('UserDocs', 'moved', ['*UserId', '*DocId', 'Role, Title', 'LastOpenedAt'], { from: 'user keyspace', v: 'user_docs' }),
          T('DocRoutes', 'moved', ['*DocId', 'SessionServer, Epoch', 'HomeRegion'], { from: 'routing store', v: 'doc_routes' }),
        ])],
        [G('Home region europe-west1 · 3 zones', 'bt', [T('doc_ops (regional)', 'changed', ['*{doc_id}#{rev:020}', '+sync quorum across 3 zones', 'only EU-homed docs'], { v: 'doc_ops' }), T('{doc_id}#head', 'same', ['h:state = e|rev'], { v: 'doc_ops' })]),
          G('Paired region europe-north1', 'bt2', [T('doc_ops replica', 'new', ['async · lag ~0.5–2 s', 'RPO-0 docs: sync, +60–100 ms'], { v: 'bt2' })])],
        [G('Per region · per cell', 'kafka', [T('Kafka + change streams', 'changed', ['regional topics', 'Spanner change streams'], { v: 'kafka' }), T('Elasticsearch (regional)', 'changed', ['indexed in home region'], { v: 'es' }), T('GCS dual-region', 'changed', ['snapshots, history, blobs'], { v: 'gcs' }), T('cell caches', 'same', ['ACL / metadata / snapshot'], { v: 'cache' })])],
      ],
      edges: [['doc_ops (regional)', 'doc_ops replica', 'async'], ['DocRoutes', 'doc_ops (regional)', 'home + epoch']],
    },
  ];
  const ST_STYLE = { new: ['#22c55e', 'NEW'], moved: ['#a78bfa', 'MOVED'], changed: ['#eab308', 'CHANGED'], same: ['#334155', ''] };
  let erdSeq = 0;
  function erdSVG(stage) {
    const spec = ERD[stage];
    const W = 1000, gap = 14, n = spec.cols.length;
    const colW = (W - 20 - gap * (n - 1)) / n;
    const boxes = {};
    const parts = [];
    let H = 0;
    const id = 'erd' + ++erdSeq;
    const cw = 6.1;
    spec.cols.forEach((groups, ci) => {
      const cx = 10 + ci * (colW + gap);
      let y = 6;
      groups.forEach((g) => {
        const gy = y;
        const gc = DBS[g.db][1];
        y += 22;
        const inner = [];
        g.tables.forEach((t) => {
          const indent = t.child ? 16 : 0;
          const bx = cx + 8 + indent, bw = colW - 16 - indent;
          const lines = (t.from ? 1 : 0) + t.cols.length + (t.idx ? 1 : 0);
          const bh = 20 + lines * 13 + 5;
          const ss = ST_STYLE[t.st] || ST_STYLE.same;
          const maxc = Math.floor((bw - 12) / cw);
          let ty = y + 32;
          const rows = [];
          if (t.from) { rows.push(`<text x="${bx + 6}" y="${ty}" class="e-from">${esc(trunc('← from ' + t.from, maxc))}</text>`); ty += 13; }
          t.cols.forEach((col) => {
            const m = /^([*+\-~>]*)(.*)$/.exec(col);
            const f = m[1], txt = m[2];
            const cls = f.includes('+') ? 'e-add' : f.includes('-') ? 'e-del' : f.includes('~') ? 'e-chg' : f.includes('*') ? 'e-pk' : 'e-col';
            const pre = f.includes('+') ? '+ ' : f.includes('-') ? '− ' : f.includes('*') ? '⚷ ' : '  ';
            rows.push(`<text x="${bx + 6}" y="${ty}" class="${cls}">${esc(trunc(pre + txt, maxc))}</text>`);
            ty += 13;
          });
          if (t.idx) rows.push(`<text x="${bx + 6}" y="${ty}" class="e-idx">${esc(trunc('idx ' + t.idx, maxc))}</text>`);
          const badge = ss[1] ? `<rect x="${bx + bw - ss[1].length * 6.4 - 10}" y="${y + 4}" width="${ss[1].length * 6.4 + 6}" height="13" rx="3" fill="${ss[0]}"/><text x="${bx + bw - ss[1].length * 6.4 - 7}" y="${y + 14}" class="e-badge">${ss[1]}</text>` : '';
          const tmax = Math.floor((bw - 12 - (ss[1] ? ss[1].length * 6.4 + 10 : 0)) / 6.6);
          inner.push(`<g class="e-box" data-v="${esc(t.v || t.n)}">
            ${t.child ? `<path d="M${bx - 10} ${y - 6} V${y + 11} H${bx}" class="e-child"/>` : ''}
            <rect x="${bx}" y="${y}" width="${bw}" height="${bh}" rx="6" class="e-rect" style="stroke:${ss[0]}" ${t.st !== 'same' ? 'stroke-width="2"' : ''}/>
            <rect x="${bx}" y="${y}" width="${bw}" height="20" rx="6" fill="${gc}" fill-opacity="0.22"/>
            <text x="${bx + 6}" y="${y + 14}" class="e-title">${esc(trunc(t.n, tmax))}${t.child ? '' : ''}</text>${badge}${rows.join('')}</g>`);
          boxes[t.n] = { x: bx, y, w: bw, h: bh, ci };
          y += bh + 8;
        });
        parts.push(`<rect x="${cx}" y="${gy}" width="${colW}" height="${y - gy + 2}" rx="9" class="e-group" style="stroke:${gc}"/>
          <text x="${cx + 8}" y="${gy + 15}" class="e-glabel" style="fill:${gc}">${esc(trunc(g.label, Math.floor((colW - 14) / 6.3)))}</text>` + inner.join(''));
        y += 12;
      });
      H = Math.max(H, y);
    });
    const edges = (spec.edges || []).map(([a, b, label]) => {
      const A = boxes[a], B = boxes[b];
      if (!A || !B) return '';
      let x1, y1, x2, y2, d;
      y1 = A.y + Math.min(A.h / 2, 28); y2 = B.y + Math.min(B.h / 2, 28);
      if (A.ci === B.ci) {
        x1 = A.x + A.w; x2 = B.x + B.w;
        d = `M${x1} ${y1} C${x1 + 40} ${y1}, ${x2 + 40} ${y2}, ${x2 + 2} ${y2}`;
      } else if (A.ci < B.ci) {
        x1 = A.x + A.w; x2 = B.x;
        d = `M${x1} ${y1} C${x1 + 40} ${y1}, ${x2 - 40} ${y2}, ${x2 - 2} ${y2}`;
      } else {
        x1 = A.x; x2 = B.x + B.w;
        d = `M${x1} ${y1} C${x1 - 40} ${y1}, ${x2 + 40} ${y2}, ${x2 + 2} ${y2}`;
      }
      const mx = (x1 + x2) / 2 + (A.ci === B.ci ? 30 : 0), my = (y1 + y2) / 2;
      const lw = label.length * 6 + 8;
      return `<path d="${d}" class="e-edge" marker-end="url(#${id}-ar)"/><rect x="${mx - lw / 2}" y="${my - 8}" width="${lw}" height="14" rx="3" class="e-elbg"/><text x="${mx}" y="${my + 3}" class="e-elabel" text-anchor="middle">${esc(label)}</text>`;
    }).join('');
    return `<svg class="erd" viewBox="0 0 ${W} ${H + 4}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Store map for stage S${stage}">
      <defs><marker id="${id}-ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="#94a3b8"/></marker></defs>
      ${parts.join('')}${edges}</svg>`;
  }
  const ERD_LEGEND = `<div class="erd-legend"><span><i style="background:#22c55e"></i>new table/store</span><span><i style="background:#a78bfa"></i>moved to another store</span><span><i style="background:#eab308"></i>changed</span><span><i style="background:#334155"></i>unchanged</span><span class="e-add">+ new column</span><span class="e-del" style="text-decoration:line-through">− dropped column</span><span class="e-pk">⚷ primary key</span></div>`;

  /* ================================================================== */
  /* Styles                                                              */
  /* ================================================================== */
  const STYLE = `<style>
    .m-database-at-every-stage svg.erd { width: 100%; height: auto; display: block; background: #070b16; border: 1px solid var(--border); border-radius: 10px; margin: 10px 0 4px; }
    .m-database-at-every-stage .e-group { fill: #0b1224; stroke-opacity: .55; stroke-width: 1.2; }
    .m-database-at-every-stage .e-glabel { font: 700 11px var(--mono); }
    .m-database-at-every-stage .e-rect { fill: #0f172a; }
    .m-database-at-every-stage .e-title { font: 700 11.5px var(--mono); fill: #e2e8f0; }
    .m-database-at-every-stage .e-col { font: 10.5px var(--mono); fill: #94a3b8; }
    .m-database-at-every-stage .e-pk { font: 700 10.5px var(--mono); fill: #fde68a; }
    .m-database-at-every-stage .e-add { font: 700 10.5px var(--mono); fill: #4ade80; color: #4ade80; }
    .m-database-at-every-stage .e-del { font: 10.5px var(--mono); fill: #f87171; color: #f87171; text-decoration: line-through; }
    .m-database-at-every-stage .e-chg { font: 10.5px var(--mono); fill: #facc15; }
    .m-database-at-every-stage .e-idx { font: italic 10px var(--mono); fill: #60a5fa; }
    .m-database-at-every-stage .e-from { font: italic 10px var(--mono); fill: #c4b5fd; }
    .m-database-at-every-stage .e-badge { font: 800 9.5px var(--mono); fill: #0b1020; }
    .m-database-at-every-stage .e-child { stroke: #64748b; fill: none; stroke-width: 1.2; }
    .m-database-at-every-stage .e-edge { stroke: #94a3b8; fill: none; stroke-width: 1.3; stroke-dasharray: 4 3; }
    .m-database-at-every-stage .e-elbg { fill: #111a2e; stroke: #334155; }
    .m-database-at-every-stage .e-elabel { font: 10px var(--mono); fill: #cbd5e1; }
    .m-database-at-every-stage .e-box.hot .e-rect { fill: #3b2a0a; stroke: #f97316 !important; stroke-width: 3; }
    .m-database-at-every-stage .e-box.hot .e-title { fill: #fdba74; }
    .m-database-at-every-stage .erd-legend { display: flex; flex-wrap: wrap; gap: 6px 16px; font-size: 12px; color: var(--muted); margin: 4px 0 10px; }
    .m-database-at-every-stage .erd-legend i { display: inline-block; width: 11px; height: 11px; border-radius: 3px; margin-right: 5px; vertical-align: -1px; }
    .m-database-at-every-stage .erd-legend .e-add, .m-database-at-every-stage .erd-legend .e-del, .m-database-at-every-stage .erd-legend .e-pk { font-family: var(--mono); }
    .m-database-at-every-stage .erd-legend .e-pk { color: #fde68a; }
    .m-database-at-every-stage .dx-stagebar { display: flex; gap: 6px; flex-wrap: wrap; }
    .m-database-at-every-stage .dx-stagebar .btn.on { border-color: var(--accent); background: #1e3a8a; }
    .m-database-at-every-stage .dx-acts { display: flex; flex-wrap: wrap; gap: 6px; }
    .m-database-at-every-stage .dx-clients { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin: 8px 0; }
    .m-database-at-every-stage .dx-client { border: 1px solid var(--border); border-radius: 8px; background: #0a1122; padding: 6px 10px; font-size: 13px; min-width: 0; }
    .m-database-at-every-stage .dx-client .who { font-weight: 700; font-size: 12px; }
    .m-database-at-every-stage .dx-client .txt { font-family: var(--mono); background: #f8fafc; color: #0f172a; border-radius: 5px; padding: 3px 7px; margin-top: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .m-database-at-every-stage .dx-client .txt.stale { background: #fde68a; }
    .m-database-at-every-stage .dx-client .txt.none { background: #334155; color: #94a3b8; }
    .m-database-at-every-stage .dx-main { display: grid; grid-template-columns: minmax(0, 1.55fr) minmax(0, 1fr); gap: 12px; align-items: start; }
    @media (max-width: 1100px) { .m-database-at-every-stage .dx-main { grid-template-columns: 1fr; } }
    .m-database-at-every-stage .dx-stores { display: grid; grid-template-columns: 1fr; gap: 8px; }
    .m-database-at-every-stage .dx-stores.two { grid-template-columns: 1fr 1fr; }
    @media (max-width: 900px) { .m-database-at-every-stage .dx-stores.two { grid-template-columns: 1fr; } }
    .m-database-at-every-stage .dx-card { border: 1px solid var(--border); border-left: 3px solid var(--dbc); border-radius: 8px; background: #0a1122; overflow: hidden; }
    .m-database-at-every-stage .dx-card-h { padding: 4px 8px; font-size: 12.5px; background: #0f1930; }
    .m-database-at-every-stage .dx-db { font-size: 11px; font-weight: 700; color: var(--dbc); margin-right: 4px; white-space: nowrap; }
    .m-database-at-every-stage .dx-tw { overflow-x: auto; }
    .m-database-at-every-stage table.dx-t { border-collapse: collapse; width: 100%; font: 11.5px var(--mono); }
    .m-database-at-every-stage table.dx-t th { text-align: left; color: #93c5fd; font-weight: 600; padding: 3px 7px; border-bottom: 1px solid var(--border); white-space: nowrap; }
    .m-database-at-every-stage table.dx-t td { padding: 3px 7px; border-bottom: 1px solid #16213a; white-space: nowrap; color: #cbd5e1; }
    .m-database-at-every-stage tr.dx-ins td { background: #14532d88; color: #dcfce7; animation: dxflash 1.6s ease-out; }
    .m-database-at-every-stage tr.dx-upd td { background: #713f1288; color: #fef3c7; animation: dxflash 1.6s ease-out; }
    @keyframes dxflash { 0% { box-shadow: inset 0 0 0 2px #f97316; } 100% { box-shadow: none; } }
    .m-database-at-every-stage .dx-log { max-height: 640px; overflow-y: auto; border: 1px solid var(--border); border-radius: 8px; background: #070b16; padding: 6px; }
    .m-database-at-every-stage .dx-st { border-left: 3px solid var(--dbc); margin: 0 0 6px; padding: 3px 6px; background: #0b1224; border-radius: 4px; }
    .m-database-at-every-stage .dx-st pre { margin: 2px 0 0; white-space: pre-wrap; word-break: break-word; font: 11.5px/1.45 var(--mono); color: #e2e8f0; }
    .m-database-at-every-stage .dx-st.dx-k-r pre { color: #93c5fd; }
    .m-database-at-every-stage .dx-st.dx-k-x { background: #2a0f12; } .m-database-at-every-stage .dx-st.dx-k-x pre { color: #fca5a5; }
    .m-database-at-every-stage .dx-st.dx-k-n pre { color: #94a3b8; font-style: italic; }
    .m-database-at-every-stage .dx-st.dx-k-a { background: #1a1230; } .m-database-at-every-stage .dx-st.dx-k-a pre { color: #d8b4fe; }
    .m-database-at-every-stage .dx-sep { font: 700 11px var(--mono); color: var(--accent); margin: 8px 0 4px; border-top: 1px dashed #334155; padding-top: 4px; }
    .m-database-at-every-stage .dx-banner { padding: 7px 10px; border-radius: 8px; margin: 6px 0; font-size: 13.5px; }
    .m-database-at-every-stage .dx-banner.bad { background: #450a0a; border: 1px solid #991b1b; }
    .m-database-at-every-stage .dx-banner.warn { background: #422006; border: 1px solid #a16207; }
    .m-database-at-every-stage .dx-banner.good { background: #052e16; border: 1px solid #166534; }
    .m-database-at-every-stage .dx-erdwrap svg.erd { max-height: 430px; }
    .m-database-at-every-stage .qp-lanes { display: grid; gap: 6px; }
    .m-database-at-every-stage .qp-lane { display: grid; grid-template-columns: 170px 1fr; gap: 8px; align-items: center; }
    .m-database-at-every-stage .qp-lname { font: 12px var(--mono); color: var(--muted); text-align: right; }
    .m-database-at-every-stage .qp-cells { display: flex; flex-wrap: wrap; gap: 3px; }
    .m-database-at-every-stage .qp-cell { width: 13px; height: 13px; border-radius: 3px; background: #1e293b; border: 1px solid #273449; transition: background .25s, box-shadow .25s; }
    .m-database-at-every-stage .qp-cell.big { width: 64px; height: 20px; font: 10px var(--mono); color: #94a3b8; display: grid; place-items: center; }
    .m-database-at-every-stage .qp-cell.on { background: #f97316; border-color: #fdba74; box-shadow: 0 0 6px #f97316aa; color: #111; }
    .m-database-at-every-stage .qp-cell.cache { background: #be123c; border-color: #fb7185; color: #fff; }
    .m-database-at-every-stage .qp-plan { font: 12px/1.5 var(--mono); background: #070b16; border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; white-space: pre-wrap; margin: 8px 0; }
    .m-database-at-every-stage .qp-plan .ph { color: var(--accent); font-weight: 700; }
    .m-database-at-every-stage .rk-keys { font: 11.5px/1.5 var(--mono); background: #070b16; border: 1px solid var(--border); border-radius: 8px; padding: 6px 10px; max-height: 190px; overflow: auto; }
    .m-database-at-every-stage .rk-keys .hot { color: #fb923c; }
    .m-database-at-every-stage .atlas-sum { display: grid; grid-template-columns: repeat(6, 1fr); gap: 6px; margin: 10px 0; }
    .m-database-at-every-stage .atlas-sum a { display: block; padding: 7px 8px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg2); font-size: 12px; color: var(--text); }
    .m-database-at-every-stage .atlas-sum a b { display: block; font-size: 15px; color: var(--accent); }
    .m-database-at-every-stage .atlas-sum a:hover { border-color: var(--accent); text-decoration: none; }
    @media (max-width: 900px) { .m-database-at-every-stage .atlas-sum { grid-template-columns: repeat(3, 1fr); } .m-database-at-every-stage .dx-clients { grid-template-columns: 1fr; } }
    .m-database-at-every-stage .calc-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); gap: 6px 16px; }
    .m-database-at-every-stage .calc-grid label { font-size: 13px; display: flex; gap: 6px; align-items: center; }
    .m-database-at-every-stage .calc-grid input[type=range] { flex: 1; }
  </style>`;

  /* ================================================================== */
  /* Per-stage content                                                   */
  /* ================================================================== */
  const SQ = []; // stage content
  SQ[0] = {
    lead: 'One VM runs the web app and Postgres. The browser PUTs the <b>whole document</b> on every autosave. The database is tiny — the problem is the <b>data model</b>: a row that is overwritten cannot merge two people\'s edits.',
    stats: [{ label: 'docs', value: '1 K' }, { label: 'biggest table', value: '30 MB' }, { label: 'peak writes', value: '~2 saves/s' }, { label: 'bytes written per 1-char edit', value: '~30 KB', tone: 'bad' }],
    ddl: [{ t: 'Postgres DDL (canonical S0)', lang: 'sql', code: `CREATE TABLE users (
  id          BIGSERIAL PRIMARY KEY,
  email       TEXT UNIQUE NOT NULL,
  name        TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE documents (
  id          BIGSERIAL PRIMARY KEY,
  owner_id    BIGINT NOT NULL REFERENCES users(id),
  title       TEXT NOT NULL DEFAULT 'Untitled document',
  content     TEXT NOT NULL DEFAULT '',          -- the whole doc, overwritten on every save
  version     INT  NOT NULL DEFAULT 0,           -- optional optimistic lock
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX documents_owner_recent ON documents (owner_id, updated_at DESC);

-- save (last writer wins):
UPDATE documents SET content = $1, version = version + 1, updated_at = now() WHERE id = $2;
-- save with optimistic lock (0 rows => HTTP 409 "someone else edited, reload"):
UPDATE documents SET content = $1, version = version + 1, updated_at = now() WHERE id = $2 AND version = $3;` }],
    q: [
      ['Open doc', 'SELECT id, title, content, version FROM documents WHERE id = $1 AND owner_id = $me;', 'PK', '1 index probe + ~30 KB TOAST read · &lt; 1 ms'],
      ['Commit (save)', 'UPDATE documents SET content=$1, version=version+1, updated_at=now() WHERE id=$2 AND version=$3;', 'PK', 'Rewrites the whole ~30 KB row: new tuple + TOAST chunks + ~30 KB WAL. No fencing — the version check is the only guard.'],
      ['List recent', 'SELECT id, title, updated_at FROM documents WHERE owner_id=$me ORDER BY updated_at DESC LIMIT 20;', 'documents_owner_recent', 'Index range scan, 20 rows. Never SELECT content here (TOAST de-toasting 20 × 30 KB).'],
      ['Share / ACL check', '— none. The ACL is <code>WHERE owner_id = $me</code>.', '—', 'Sharing is impossible without a new table (S1 doc_acl).'],
      ['Version history', '— none. Every save destroys the previous content.', '—', 'A trigger copying to documents_history would cost 30 KB per save.'],
      ['Add comment', '— none.', '—', '—'],
    ],
    sizes: [['users', '100', '~20 KB', 'tiny'], ['documents', '1 K', '~30 MB (TOAST)', '+ a few rows/day'], ['WAL', '—', '~60 KB/s at peak', '2 saves/s × 30 KB · ~1.8 GB/day of WAL for a 30 MB table']],
    breaks: { metric: 'Lost-update rate on shared docs ≈ every save once 2 people edit (or ~50%+ saves get 409 with the version check)', html: 'Nothing about the database is slow. What breaks is <b>collaboration itself</b>: a row-level overwrite can only pick a winner. Diffs + merge (3-way) helps a bit; real-time co-editing needs an <b>ordered log of small operations</b>.' },
    mig: [
      { title: 'Expand', html: 'Create <code>doc_operations</code>, <code>doc_snapshots</code>, <code>doc_acl</code>. <code>ALTER TABLE documents ADD COLUMN head_rev BIGINT NOT NULL DEFAULT 0</code> (metadata-only in PG ≥ 11). Add <code>uuid UUID</code>, backfill <code>gen_random_uuid()</code> in 1 K-row batches, then <code>CREATE UNIQUE INDEX CONCURRENTLY</code>. Keep the BIGINT id for URL redirects.' },
      { title: 'Backfill', html: 'Per doc: <code>INSERT INTO doc_snapshots (doc_id, rev, content) VALUES ($uuid, 0, jsonb_build_object(\'text\', content)) ON CONFLICT DO NOTHING</code> + an owner row in <code>doc_acl</code>. Idempotent, restartable, throttled.' },
      { title: 'Cut over lazily, per doc', html: 'The first time the new collab server opens a doc it takes <code>SELECT … FOR UPDATE</code>, re-snapshots from the <i>current</i> content (it may have changed since the backfill) and sets <code>migrated = true</code>. The old Save endpoint answers 409 "doc upgraded, reload" for migrated docs.' },
      { title: 'Verify', html: '<code>sha256(content) = sha256(snapshot text)</code> for every doc; dashboard of <code>count(*) WHERE NOT migrated</code> → force-migrate the tail after 30 days.' },
      { title: 'Contract', html: 'Back up and drop <code>documents.content</code>; delete the Save endpoint. (Expand → migrate → contract: never a big-bang.)' },
    ],
  };
  SQ[1] = {
    lead: 'One app server holds WebSockets and an in-memory <b>Jupiter OT engine</b> per open doc. The DB stops storing "the document" and starts storing <b>what happened to it</b>: an append-only op log with gap-free revisions, plus periodic snapshots.',
    stats: [{ label: 'docs', value: '100 K' }, { label: 'op rows / day', value: '~30 M' }, { label: 'op log growth', value: '~3.6 GB/day', tone: 'warn' }, { label: 'peak commits', value: '1 K/s' }],
    ddl: [{ t: 'Postgres DDL (canonical S1)', lang: 'sql', code: `CREATE TABLE documents (
  id            UUID PRIMARY KEY,
  owner_id      BIGINT NOT NULL REFERENCES users(id),
  title         TEXT NOT NULL,
  head_rev      BIGINT NOT NULL DEFAULT 0,        -- last committed revision
  snapshot_rev  BIGINT NOT NULL DEFAULT 0,        -- latest snapshot revision
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at    TIMESTAMPTZ                       -- trash (soft delete, 30 days)
) WITH (fillfactor = 80);                         -- room for HOT updates of head_rev
CREATE TABLE doc_operations (                     -- append-only, one row per op
  doc_id      UUID   NOT NULL REFERENCES documents(id),
  rev         BIGINT NOT NULL,                    -- server-assigned, gap-free
  author_id   BIGINT NOT NULL,
  client_id   TEXT   NOT NULL,                    -- one per browser tab/session
  client_seq  INT    NOT NULL,                    -- per-client counter -> idempotent retries
  op          JSONB  NOT NULL,                    -- e.g. [{"r":120},{"i":"hello"},{"d":3}]
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (doc_id, rev),
  UNIQUE (doc_id, client_id, client_seq)
);
CREATE TABLE doc_snapshots (
  doc_id      UUID   NOT NULL REFERENCES documents(id),
  rev         BIGINT NOT NULL,
  content     JSONB  NOT NULL,                    -- full doc model at rev
  PRIMARY KEY (doc_id, rev)
);
CREATE TABLE doc_acl (
  doc_id          UUID NOT NULL REFERENCES documents(id),
  principal_type  TEXT NOT NULL CHECK (principal_type IN ('user','group','domain','anyone')),
  principal_id    TEXT NOT NULL,
  role            TEXT NOT NULL CHECK (role IN ('owner','editor','commenter','viewer')),
  PRIMARY KEY (doc_id, principal_type, principal_id)
);
-- "Shared with me" / "Recent" need the reverse direction:
CREATE INDEX doc_acl_by_principal ON doc_acl (principal_type, principal_id);` },
    { t: 'Commit path (Node.js, node-postgres)', lang: 'js', code: `// Called by the OT engine AFTER it transformed the op to the current head.
async function commitOp(pg, doc, op, author, clientId, clientSeq) {
  const rev = doc.headRev + 1;
  const c = await pg.connect();
  try {
    await c.query('BEGIN');
    await c.query(
      'INSERT INTO doc_operations (doc_id, rev, author_id, client_id, client_seq, op) VALUES ($1,$2,$3,$4,$5,$6)',
      [doc.id, rev, author, clientId, clientSeq, JSON.stringify(op)]);
    const r = await c.query(
      'UPDATE documents SET head_rev = $2, updated_at = now() WHERE id = $1 AND head_rev = $3',
      [doc.id, rev, rev - 1]);
    if (r.rowCount !== 1) throw new Error('head moved: reload doc state');  // should never happen on 1 box
    await c.query('COMMIT');           // fsync'd (synchronous_commit = on) BEFORE we ack
    doc.headRev = rev;
    return rev;                         // -> ack {rev} to author, broadcast op to others
  } catch (e) {
    await c.query('ROLLBACK');
    if (e.code === '23505') return lookupExistingRev(c, doc.id, clientId, clientSeq); // retry = re-ack
    throw e;
  } finally { c.release(); }
}` }],
    q: [
      ['Open doc', `SELECT role FROM doc_acl WHERE doc_id=$1 AND principal_id IN ($me,'*');<br>SELECT rev, content FROM doc_snapshots WHERE doc_id=$1 ORDER BY rev DESC LIMIT 1;<br>SELECT rev, op FROM doc_operations WHERE doc_id=$1 AND rev &gt; $snap ORDER BY rev;`, 'PKs (doc_id, …)', '3 queries; snapshot ≤ 100 KB + avg 250 ops (snapshot every 500) × 120 B ≈ 30 KB; replay ~1 ms'],
      ['Commit op', 'BEGIN; INSERT INTO doc_operations …; UPDATE documents SET head_rev=$rev WHERE id=$1 AND head_rev=$rev-1; COMMIT;', 'PK + UNIQUE (doc_id, client_id, client_seq)', '2 index inserts + 1 HOT update + 1 fsync (group commit) ≈ 1–2 ms. The <code>head_rev = $rev-1</code> guard makes revs gap-free.'],
      ['List recent', 'SELECT d.id, d.title, d.updated_at FROM doc_acl a JOIN documents d ON d.id=a.doc_id WHERE a.principal_type=\'user\' AND a.principal_id=$me AND d.deleted_at IS NULL ORDER BY d.updated_at DESC LIMIT 20;', 'doc_acl_by_principal', 'Index scan of my ~50 grants + 50 PK lookups + sort · ~2 ms'],
      ['Share / ACL check', 'INSERT INTO doc_acl VALUES ($doc,\'user\',$uid,\'commenter\');<br>check: PK lookup once per socket join', 'PK', 'The collab server caches the role for the socket\'s lifetime → revocation must kick live sockets (see <a href="#/permissions-sharing">permissions</a>).'],
      ['Version history', 'SELECT rev, author_id, created_at FROM doc_operations WHERE doc_id=$1 ORDER BY rev DESC LIMIT 2000;', 'PK (backward scan)', 'Group by author × 5 min in the app; show rev R = nearest snapshot ≤ R + replay.'],
      ['Add comment', '— no table yet (S2)', '—', '—'],
    ],
    sizes: [['documents', '100 K', '~30 MB', 'HOT-updated 1 K/s'], ['doc_operations', '+30 M/day', '3.6 GB/day logical → ~7 GB/day on disk (tuple header + 2 indexes)', '~210 GB / 30 days on one disk'], ['doc_snapshots', '~200 K (keep 2/doc)', '~6 GB', '+~60 K snapshots/day, old ones deleted'], ['doc_acl', '~300 K', '~30 MB', '—']],
    breaks: { metric: 'One box: ~10 K sockets, OT CPU, and every deploy = 100 % of sessions reconnect', html: 'The database is fine (2 K row writes/s is easy). What breaks is the <b>single app box</b>: it is a SPOF, its RAM holds every open doc, and the op log on one disk grows ~7 GB/day.' },
    mig: [
      { title: 'Fencing column first', html: '<code>ALTER TABLE documents ADD COLUMN owner_epoch BIGINT NOT NULL DEFAULT 0</code> (instant). Ship the fenced commit (<code>AND owner_epoch = $mine</code>) while there is still one server — boring now, life-saving later.' },
      { title: 'Partitioned op log, dual-write', html: 'Create <code>doc_operations_p … PARTITION BY HASH (doc_id)</code> with 16 partitions. The commit txn inserts into <b>both</b> tables — same database, so it\'s atomic for free.' },
      { title: 'Backfill', html: '<code>INSERT INTO doc_operations_p SELECT * FROM doc_operations WHERE doc_id &gt;= $a AND doc_id &lt; $b ON CONFLICT DO NOTHING</code>, in ranges, paused when replica lag &gt; 1 s.' },
      { title: 'Verify', html: 'Per doc: <code>count(*)</code> and <code>max(rev)</code> equal in both tables and <code>max(rev) = documents.head_rev</code>; random sample of ops compared byte-for-byte.' },
      { title: 'Swap names, stop dual-write', html: 'One txn with <code>SET lock_timeout = \'2s\'</code>: rename old → <code>_old</code>, new → <code>doc_operations</code>. Retry on timeout. Drop <code>_old</code> a week later.' },
      { title: 'Scale out the app tier', html: 'Add Redis leases + 8 collab servers behind a flag; move docs onto the hash ring by % of doc_id; every move = lease acquire with <b>epoch + 1</b>. Add 2 read replicas for list/metadata reads.' },
    ],
  };
  SQ[2] = {
    lead: 'Eight collab servers; <b>exactly one owns each doc</b> (consistent hash + Redis lease, TTL 10 s). Every commit carries the owner\'s <b>epoch</b> as a fencing token. Comments, history, blobs and a "recent" list join the schema. Still one Postgres primary — and that is what breaks.',
    stats: [{ label: 'docs', value: '20 M' }, { label: 'op rows / day', value: '~0.9 B' }, { label: 'op log growth', value: '~110 GB/day', tone: 'bad' }, { label: 'primary row writes', value: '~60 K/s', tone: 'bad' }],
    ddl: [{ t: 'Postgres DDL (S2 additions)', lang: 'sql', code: `ALTER TABLE documents ADD COLUMN owner_epoch BIGINT NOT NULL DEFAULT 0;   -- fencing token of current owner lease
ALTER TABLE documents SET (fillfactor = 70, autovacuum_vacuum_scale_factor = 0.01,
                           autovacuum_vacuum_cost_limit = 2000);         -- 30K head_rev updates/s

-- op commit is fenced (0 rows => I am no longer the owner => ROLLBACK, drop the doc):
--   UPDATE documents SET head_rev = $rev WHERE id = $doc AND head_rev = $rev-1 AND owner_epoch = $myEpoch;

CREATE TABLE doc_operations_p (LIKE doc_operations INCLUDING ALL) PARTITION BY HASH (doc_id);
CREATE TABLE doc_operations_p00 PARTITION OF doc_operations_p FOR VALUES WITH (MODULUS 16, REMAINDER 0);
-- … p01 … p15

CREATE TABLE comments (
  id          UUID PRIMARY KEY,
  doc_id      UUID NOT NULL,
  parent_id   UUID,                                -- replies
  author_id   BIGINT NOT NULL,
  anchor      JSONB NOT NULL,                      -- {start_rev, start, end} re-mapped through later ops
  body        TEXT NOT NULL,
  resolved    BOOLEAN NOT NULL DEFAULT false,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX comments_doc ON comments (doc_id, created_at);
CREATE TABLE doc_revisions (                       -- named versions + auto-grouped history entries
  doc_id UUID, rev BIGINT, name TEXT, created_by BIGINT, created_at TIMESTAMPTZ, PRIMARY KEY (doc_id, rev));
CREATE TABLE blobs (id UUID PRIMARY KEY, doc_id UUID, object_key TEXT, sha256 BYTEA, bytes BIGINT, mime TEXT);
CREATE TABLE user_recent_docs (user_id BIGINT, doc_id UUID, last_opened_at TIMESTAMPTZ, PRIMARY KEY (user_id, doc_id));
CREATE INDEX recent_by_user ON user_recent_docs (user_id, last_opened_at DESC);` },
    { t: 'Redis key layout', lang: 'redis', code: `# owner lease: acquire (NX) with a fresh epoch, renew every 3 s, TTL 10 s
INCR doc:epoch:{7f3a9c2e-...}                       # -> 42  (monotonic fencing token)
SET doc:owner:{7f3a9c2e-...} "collab-3|epoch=42" NX PX 10000
# renew only if still mine (Lua compare-and-pexpire):
EVAL "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('PEXPIRE',KEYS[1],ARGV[2]) else return 0 end" 1 doc:owner:{7f3a9c2e-...} "collab-3|epoch=42" 10000

# presence (ephemeral, never in the op log)
HSET presence:{7f3a9c2e-...} s-a1 '{"u":42,"cursor":3,"color":"#60a5fa"}'
EXPIRE presence:{7f3a9c2e-...} 30
SET session:s-a1 '{"user":42,"doc":"7f3a9c2e-..."}' EX 86400` },
    { t: 'Fenced commit (Java, JDBC)', lang: 'java', code: `long commit(Connection c, UUID doc, long rev, long myEpoch, Op op) throws SQLException {
  c.setAutoCommit(false);
  try (PreparedStatement ins = c.prepareStatement(
         "INSERT INTO doc_operations (doc_id, rev, author_id, client_id, client_seq, op) VALUES (?,?,?,?,?,?::jsonb)");
       PreparedStatement head = c.prepareStatement(
         "UPDATE documents SET head_rev = ?, updated_at = now() WHERE id = ? AND head_rev = ? AND owner_epoch = ?")) {
    ins.setObject(1, doc); ins.setLong(2, rev); ins.setLong(3, op.author);
    ins.setString(4, op.clientId); ins.setInt(5, op.clientSeq); ins.setString(6, op.json);
    ins.executeUpdate();
    head.setLong(1, rev); head.setObject(2, doc); head.setLong(3, rev - 1); head.setLong(4, myEpoch);
    if (head.executeUpdate() != 1) { c.rollback(); throw new FencedException(doc, myEpoch); } // stop serving doc
    c.commit();                          // synchronous_commit=on + sync standby => durable before ack
    return rev;
  } catch (SQLException e) { c.rollback(); throw e; }
}` }],
    q: [
      ['Open doc', 'GET doc:owner:{doc} → route to owner. Warm: owner serves from RAM (0 DB queries). Cold: snapshot from a <b>replica</b> (immutable rows), tail <code>rev &gt; $snap</code> from the <b>primary</b>.', 'PKs', '1 Redis GET + 2 SQL; replica lag can\'t corrupt because the tail read is from the primary and must reach head_rev'],
      ['Commit op (fenced)', 'INSERT …; UPDATE documents SET head_rev=$rev WHERE id=$1 AND head_rev=$rev-1 AND owner_epoch=$e;', 'PK + UNIQUE', '~2–4 ms incl. sync standby; 0 rows ⇒ fenced. 30 K/s on one primary = the bottleneck'],
      ['List recent', 'SELECT r.doc_id, d.title, r.last_opened_at FROM user_recent_docs r JOIN documents d ON d.id=r.doc_id WHERE r.user_id=$me ORDER BY r.last_opened_at DESC LIMIT 20;', 'recent_by_user', 'Index range 20 rows + 20 PK lookups, on a replica · ~2 ms'],
      ['Shared with me / ACL', 'SELECT doc_id, role FROM doc_acl WHERE principal_type=\'user\' AND principal_id=$me;', 'doc_acl_by_principal', 'Without that index: seq scan of 60 M rows (seconds). Check on op = cached role per socket.'],
      ['Version history', 'SELECT rev, name, created_by, created_at FROM doc_revisions WHERE doc_id=$1 ORDER BY rev DESC LIMIT 50;', 'PK', 'Snapshotter writes an auto entry per author × 5-min group; preview = snapshot + replay'],
      ['Add comment', 'INSERT INTO comments (id, doc_id, author_id, anchor, body) VALUES (…);  list: WHERE doc_id=$1 ORDER BY created_at', 'comments_doc', '1 row; anchor re-mapped through ops after start_rev on read'],
    ],
    sizes: [['documents', '20 M', '~6 GB', '30 K HOT updates/s → vacuum pressure'], ['doc_operations (16 partitions)', '+0.9 B/day', '110 GB/day logical, ~220 GB/day on disk', '~6.6 TB / 30 days — on ONE primary'], ['doc_snapshots', '~40 M', '~1.2 TB', 'TOASTed JSONB'], ['doc_acl / comments', '60 M / 40 M', '~6 GB / ~10 GB', '—'], ['user_recent_docs', '~50 M', '~5 GB', 'upsert per open (3 K/s)'], ['Redis', '~10 K leases + presence', '&lt; 100 MB', 'pure RAM, TTL\'d']],
    breaks: { metric: 'Primary at ~60 K row writes/s, WAL ~50 MB/s, replica lag 1–5 s, autovacuum behind on documents, 6.6 TB/month', html: 'Op-log inserts and the per-op <code>head_rev</code> update all land on <b>one primary</b>. WAL volume makes replicas lag; dead tuples from 30 K updates/s outrun autovacuum; the table outgrows the disk and every index rebuild or restore takes a day. "Shared with me" via <code>doc_acl</code> fights the commit path for the same buffers.' },
    mig: [
      { title: 'Dual-write the op log', html: 'Postgres stays the source of truth (ack after PG commit). The owner also writes each op to Bigtable <b>asynchronously</b> (shadow).' },
      { title: 'Backfill history', html: 'A batch job reads ops per doc in PK order and writes Bigtable rows <code>{doc_id}#{rev:020}</code>. Same key + same cell timestamp ⇒ idempotent; restart anywhere.' },
      { title: 'Shadow reads', html: 'On doc open, also rebuild from Bigtable and compare a checksum of the model at <code>head_rev</code>. Mismatches → metric + sample to a debug bucket. Target: 0 for 7 days.' },
      { title: 'Per-doc cut-over at an owner hand-off', html: 'New owner bumps the epoch and sets <code>documents.oplog_store = \'bigtable\'</code>; from that epoch the Bigtable <code>#head</code> CheckAndMutate is the commit point. Roll out 1 % → 100 % by doc hash; roll back = next hand-off flips it back.' },
      { title: 'Metadata → 64 shards', html: 'CDC (logical replication / Debezium) from PG into the sharded cluster keyed by <code>doc_id</code>; row-diff to verify (VDiff-style); switch reads, then writes with a seconds-long per-table write freeze.' },
      { title: 'ACL → relation tuples; build the derived stores', html: 'Backfill tuples from <code>doc_acl</code>; <b>shadow-check</b> every decision both ways, log mismatches, then flip. Add outbox → Kafka; bootstrap <code>user_docs</code> and Elasticsearch with a full backfill, then tail the stream from the offset recorded at backfill start.' },
      { title: 'Contract', html: 'After 7 clean days: stop PG op writes, archive partitions to GCS, drop them one by one.' },
    ],
  };
  SQ[3] = {
    lead: 'Stop asking one database to do four jobs. <b>Metadata</b> → sharded SQL by <code>doc_id</code>; <b>op log</b> → Bigtable rows <code>{doc_id}#{rev}</code>; <b>snapshots</b> → GCS objects with pointer rows; <b>ACL</b> → a Zanzibar-style tuple store; <b>derived views</b> (user_docs, search, notifications) fed from an outbox → Kafka.',
    stats: [{ label: 'docs', value: '500 M' }, { label: 'op rows / day', value: '~12 B' }, { label: 'op log growth', value: '~1.5 TB/day', tone: 'warn' }, { label: 'SQL shards', value: '64' }],
    ddl: [{ t: 'Sharded SQL (Citus syntax; Vitess = same idea with a VSchema)', lang: 'sql', code: `SET citus.shard_count = 64;
SELECT create_distributed_table('documents', 'id');
SELECT create_distributed_table('doc_acl',       'doc_id', colocate_with => 'documents');
SELECT create_distributed_table('comments',      'doc_id', colocate_with => 'documents');
SELECT create_distributed_table('doc_revisions', 'doc_id', colocate_with => 'documents');
SELECT create_distributed_table('blobs',         'doc_id', colocate_with => 'documents');

CREATE TABLE snapshots (doc_id UUID, rev BIGINT, object_key TEXT, bytes INT,
                        PRIMARY KEY (doc_id, rev));          -- gs://snapshots/{doc_id}/{rev}.pb.zst
SELECT create_distributed_table('snapshots', 'doc_id', colocate_with => 'documents');

CREATE TABLE outbox (id BIGSERIAL, aggregate_id UUID, type TEXT, payload JSONB,
                     created_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (aggregate_id, id));
SELECT create_distributed_table('outbox', 'aggregate_id', colocate_with => 'documents');
-- same shard as the doc => "write comment + outbox row" is ONE local transaction

-- separate keyspace, sharded by user_id, maintained from the change stream:
CREATE TABLE user_docs (user_id BIGINT, doc_id UUID, role TEXT, title TEXT, owner_name TEXT,
                        last_opened_at TIMESTAMPTZ, shared_at TIMESTAMPTZ, PRIMARY KEY (user_id, doc_id));
CREATE INDEX user_docs_recent ON user_docs (user_id, last_opened_at DESC);
CREATE INDEX user_docs_shared ON user_docs (user_id, shared_at DESC) WHERE role <> 'owner';
SELECT create_distributed_table('user_docs', 'user_id');` },
    { t: 'Bigtable: doc_ops (row key + column families)', lang: 'bash', code: `cbt createtable doc_ops "families=o:maxversions=1,h:maxversions=1"

# one row per op                     family o (op)
# 7f3a9c2e-…#00000000000000001043  -> o:author=42  o:client_id=c-alice-1  o:client_seq=17
#                                     o:op=<protobuf bytes ~80 B>  o:ts=1764484440123
#                                     (cell timestamp = owner epoch -> a zombie's lower-epoch cell is shadowed)
# one head row per doc               family h (head)
# 7f3a9c2e-…#head                  -> h:state = "e=00000000000000000042|rev=00000000000000001043"
#
# open doc  = ReadRows range [doc#{snap+1:020}, doc#head)   -> ONE contiguous scan, one tablet
# zero-pad the rev to 20 digits or "…#10" sorts before "…#9"` },
    { t: 'Fenced commit on Bigtable (Go)', lang: 'go', code: `// commit = (1) write the op row, (2) CheckAndMutate the head row. Ack only after (2) matched.
func Commit(ctx context.Context, tbl *bigtable.Table, doc string, rev, epoch int64, op *Op) error {
	opRow := fmt.Sprintf("%s#%020d", doc, rev)
	m := bigtable.NewMutation()
	ts := bigtable.Timestamp(epoch * 1000) // cell version = epoch (micros granularity)
	m.Set("o", "author", ts, []byte(op.Author))
	m.Set("o", "client_id", ts, []byte(op.ClientID))
	m.Set("o", "client_seq", ts, []byte(strconv.Itoa(op.ClientSeq)))
	m.Set("o", "op", ts, op.Bytes)
	if err := tbl.Apply(ctx, opRow, m); err != nil {
		return err
	}
	want := fmt.Sprintf("e=%020d|rev=%020d", epoch, rev-1)
	cond := bigtable.ChainFilters(
		bigtable.FamilyFilter("h"), bigtable.ColumnFilter("state"),
		bigtable.ValueFilter(regexp.QuoteMeta(want)))
	set := bigtable.NewMutation()
	set.Set("h", "state", bigtable.Now(), []byte(fmt.Sprintf("e=%020d|rev=%020d", epoch, rev)))
	// readers use bigtable.LatestNFilter(1): the highest cell timestamp (= highest epoch) wins
	var matched bool
	if err := tbl.Apply(ctx, doc+"#head", bigtable.NewCondMutation(cond, set, nil),
		bigtable.GetCondMutationResult(&matched)); err != nil {
		return err
	}
	if !matched {
		return ErrFenced // someone else owns the doc (or head moved): never ack, drop the doc
	}
	return nil
}` },
    { t: 'Cassandra equivalent (CQL)', lang: 'sql', code: `CREATE TABLE doc_ops (
  doc_id uuid, bucket int, rev bigint,          -- bucket = rev / 10000 bounds partition size (~1.2 MB)
  author_id bigint, client_id text, client_seq int, op blob, ts timestamp,
  PRIMARY KEY ((doc_id, bucket), rev)
) WITH CLUSTERING ORDER BY (rev ASC)
  AND compaction = {'class': 'LeveledCompactionStrategy'};
CREATE TABLE doc_heads (doc_id uuid PRIMARY KEY, head_rev bigint, owner_epoch bigint);

-- fencing = lightweight transaction (Paxos round, ~4 RTTs inside the DC):
UPDATE doc_heads SET head_rev = 1043 WHERE doc_id = ? IF head_rev = 1042 AND owner_epoch = 42;` },
    { t: 'Relation tuples, Elasticsearch mapping, Kafka topics', lang: 'json', code: `// Zanzibar-style tuples  (namespace, object_id, relation, subject)
["doc",    "7f3a…", "owner",     "user:42"]
["doc",    "7f3a…", "editor",    "user:77"]
["doc",    "7f3a…", "commenter", "user:105"]
["doc",    "7f3a…", "parent",    "folder:f9"]
["folder", "f9",    "viewer",    "group:eng#member"]

// PUT /docs  (Elasticsearch)
{ "settings": { "number_of_shards": 32, "number_of_replicas": 1, "refresh_interval": "5s" },
  "mappings": { "properties": {
    "doc_id": { "type": "keyword" }, "title": { "type": "text" }, "body": { "type": "text" },
    "acl_principals": { "type": "keyword" },      // ["user:42","group:eng","domain:acme.com"]
    "owner": { "type": "keyword" }, "updated_at": { "type": "date" }, "rev": { "type": "long" } } } }

// Kafka: doc-changes (key doc_id, 256 partitions, RF 3, min.insync.replicas 2, 7 days)
//        acl-changes (key doc_id) · comment-events (key doc_id) · notifications (key user_id)` }],
    q: [
      ['Open doc', 'Check(doc:{id}#viewer@user:me, zookie) → SELECT object_key FROM snapshots WHERE doc_id=$1 ORDER BY rev DESC LIMIT 1 → GCS GET → Bigtable ReadRows [doc#{snap+1}, doc#head)', 'shard key doc_id (1 shard) · row-key prefix', '1 authz RPC + 1 shard + 1 GCS GET (~20 ms) + 1 contiguous scan. GCS and the scan can run in parallel.'],
      ['Commit op (fenced)', 'MutateRow doc#rev ; CheckAndMutateRow doc#head IF h:state == e|rev-1', 'row key', '2 single-row RPCs, ~4–8 ms; fencing = the CAS. 400 K/s spread over tablets by doc_id hash.'],
      ['List recent', 'SELECT doc_id, title, role, last_opened_at FROM user_docs WHERE user_id=$me ORDER BY last_opened_at DESC LIMIT 20;', 'user_docs_recent (1 user shard)', '1 shard, 20 rows, titles denormalized → no join'],
      ['Shared with me', 'SELECT … FROM user_docs WHERE user_id=$me AND role &lt;&gt; \'owner\' ORDER BY shared_at DESC LIMIT 50;', 'user_docs_shared', 'Without user_docs: scatter to all 64 doc shards (p99 = slowest of 64)'],
      ['Version history', 'SELECT rev, name, created_by FROM doc_revisions WHERE doc_id=$1 ORDER BY rev DESC LIMIT 50; diff = Bigtable range read', 'PK on doc shard', '1 shard + on-demand range scans'],
      ['Add comment', 'BEGIN; INSERT INTO comments …; INSERT INTO outbox (aggregate_id=doc_id, \'comment.created\', …); COMMIT;', 'co-located by doc_id', 'One local txn on one shard; Kafka publish is async via the relay'],
    ],
    sizes: [['documents + acl + comments + revisions (64 shards)', '500 M docs', '~1.5 TB → ~25 GB/shard', 'fits RAM-ish per shard'], ['user_docs (by user_id)', '~800 M', '~120 GB', '+projector writes'], ['Bigtable doc_ops', '+12 B/day', '~1.5 TB/day', 'kept forever (until S4 tiering) → ~530 TB/yr'], ['GCS snapshots', '500 M × 1–2', '~20–40 TB', '~40 KB each compressed'], ['Kafka doc-changes', '~100 K msg/s (batched per doc)', '~12 TB × RF3 / 7 days', '—'], ['Elasticsearch docs', '500 M', '~15 TB primary', 'debounced ~30 s/doc']],
    breaks: { metric: 'Hot docs (10 K viewers on one owner) · 300 K sockets on the OT boxes · Bigtable cost growing ~1.5 TB/day forever', html: 'Storage now scales by adding nodes. What breaks is the <b>compute/connection layer</b> (sockets and OT on the same boxes, hot docs fan-out) and the <b>bill</b>: an untiered op log keeps every keystroke forever on SSD.' },
    mig: [
      { title: 'Tiering: compaction workers', html: 'For ops older than 30 days per doc: write <code>gs://history/{doc}/{from}-{to}.ops.zst</code> (<code>ifGenerationMatch=0</code>), then insert the <code>history_chunks</code> pointer, and only then delete those Bigtable rows. Never an age-based GC policy — GC before compaction = silent data loss.' },
      { title: 'Routing table replaces Redis leases', html: 'Dual-write leases to Redis and <code>doc_routes</code>; seed <code>doc_routes.epoch = redis epoch + 1</code> so epochs stay monotonic; gateways read <code>doc_routes</code>; then retire Redis leases.' },
      { title: 'Connections ≠ compute', html: 'Edge gateways take over sockets region by region; clients reconnect with jittered backoff (0–30 s) and resync from their last rev.' },
      { title: 'Reshard 64 → 256', html: 'Split each shard into 4 (Citus shard split / Vitess Reshard): copy + catch-up replication, row-diff, short write cut-over per shard.' },
      { title: 'Caches', html: 'Add ACL / metadata / snapshot caches with short TTLs and explicit invalidation from <code>acl-changes</code> (negative entries ≤ 10 s).' },
    ],
  };
  SQ[4] = {
    lead: 'Same stores, bigger — plus three ideas: <b>tiering</b> (hot ops 30 days in Bigtable, older ops compacted into history chunks in GCS), a strongly consistent <b>routing table</b> (doc → session server + epoch), and <b>caches</b> for ACL checks, metadata and recent snapshots.',
    stats: [{ label: 'docs', value: '5 B' }, { label: 'op log growth', value: '~15 TB/day' }, { label: 'Bigtable hot (30 d)', value: '~450 TB', tone: 'warn' }, { label: 'SQL shards', value: '256' }],
    ddl: [{ t: 'S4 additions', lang: 'sql', code: `-- cold history (Bigtable keeps only 30 days)
CREATE TABLE history_chunks (
  doc_id UUID, from_rev BIGINT, to_rev BIGINT, object_key TEXT,   -- gs://history/{doc_id}/{from}-{to}.ops.zst
  ops INT, bytes INT, PRIMARY KEY (doc_id, from_rev));
SELECT create_distributed_table('history_chunks', 'doc_id', colocate_with => 'documents');

-- routing table in a strongly consistent store (Spanner/etcd-class), replaces Redis leases
CREATE TABLE doc_routes (
  doc_id            UUID PRIMARY KEY,
  session_server    TEXT NOT NULL,        -- e.g. 'sess-17'
  epoch             BIGINT NOT NULL,      -- fencing token, +1 on every ownership change
  lease_expires_at  TIMESTAMPTZ NOT NULL);
-- acquire / steal an expired lease (single-row CAS):
UPDATE doc_routes SET session_server = $me, epoch = epoch + 1, lease_expires_at = now() + interval '10 s'
 WHERE doc_id = $1 AND (lease_expires_at < now() OR session_server = $me) RETURNING epoch;

CREATE TABLE quotas (principal TEXT, resource TEXT, window_start TIMESTAMPTZ, used INT,
                     PRIMARY KEY (principal, resource, window_start));` },
    { t: 'Bigtable GC + cache keys', lang: 'bash', code: `# hot tier: 30 days. NOT an age-based GC policy: cell timestamps carry the owner epoch, and
# GC-before-compaction would silently drop ops that were never chunked. The compaction worker
# deletes rows (MutateRows DeleteRow) only AFTER the history chunk + pointer are durable.
cbt setgcpolicy doc_ops o maxversions=1
# cache keys (Memcache/Redis per cluster)
#   acl:{doc_id}:{user_id}  -> "editor"            TTL 60 s   (negative "none": 10 s)
#   doc:{doc_id}            -> {title, owner, home} TTL 300 s
#   snap:{doc_id}           -> latest snapshot bytes TTL 600 s (hot docs: thousands of opens/min)` }],
    q: [
      ['Open doc', 'doc_routes (cached at gateway, epoch-checked) → acl cache → snapshot cache (miss → GCS) → Bigtable tail', 'PK / cache keys', 'Typical: 0 SQL queries; p50 ~120 ms incl. network; hot doc opens served by the snapshot cache'],
      ['Commit op (fenced)', 'per-doc batch every ~20 ms: N op rows + ONE head CAS', 'row key', 'Amortizes the CAS: 4 M ops/s ⇒ ~1 M head CAS/s'],
      ['List recent', 'user_docs_recent + metadata cache for titles that changed', 'user shard', '1 shard; titles may lag the rename by seconds'],
      ['ACL check', 'GET acl:{doc}:{user} → miss → authz Check(zookie)', 'cache', '~95 % hits; invalidated from acl-changes'],
      ['Version history', '&lt; 30 d: Bigtable range; &gt; 30 d: SELECT object_key FROM history_chunks WHERE doc_id=$1 AND from_rev &lt;= $r ORDER BY from_rev DESC LIMIT 1 → GCS', 'PK', 'Old history at author × 5-min granularity'],
      ['Add comment', 'quota check (UPDATE quotas … AND used &lt; 60) + comment + outbox in one shard txn', 'PK', 'Rate limits protect from comment spam / runaway bots'],
    ],
    sizes: [['sharded SQL (256 shards)', '5 B docs', '~15 TB → ~60 GB/shard', '—'], ['user_docs', '~8 B', '~1.2 TB', '—'], ['Bigtable doc_ops (hot)', '30 days', '~15 TB/day × 30 ≈ 450 TB', 'deleted after chunking'], ['GCS history chunks (cold)', '—', '~1.5 TB/day (≈10 % of raw)', '~550 TB/yr'], ['GCS snapshots', '~5 B', '~200 TB', '—'], ['doc_routes', '~1.5 M (open docs only)', '&lt; 1 GB', 'rows expire with leases'], ['caches', '—', 'a few GB per cluster', 'TTL']],
    breaks: { metric: 'Cross-continent collaborator latency p99 > 300 ms · one region outage = global outage', html: 'Everything is in one region. A user in Sydney editing with a colleague pays ~2 × 150 ms per round trip to us-central; a regional outage takes every doc down; EU customers ask where their data lives.' },
    mig: [
      { title: 'Assign home regions', html: 'Backfill <code>home_region</code> per doc from org policy (EU orgs → europe-west1) or the creator\'s location; new docs get it at create time.' },
      { title: 'Metadata → Spanner', html: 'CDC from the 256 shards into the interleaved Spanner schema; backfill; row-compare; cut over <b>per cell</b> (write freeze of seconds per cell).' },
      { title: 'Tuples → Spanner', html: 'Zanzibar on Spanner: dual-write tuples, compare every Check result for a week, flip reads, retire the old store.' },
      { title: 'Regionalize the op log', html: 'Per doc whose home ≠ current: drain the owner (pause commits ~200 ms), copy the tail, <b>bump epoch</b> in the new region, update <code>DocRoutes</code>, resume; clients resync from their last rev.' },
      { title: 'Replication + verification', html: 'Turn on async replication to paired regions; RPO-0 opt-in docs commit cross-region synchronously. A residency scanner asserts EU docs\' rows and objects exist only in EU locations.' },
    ],
  };
  SQ[5] = {
    lead: 'Every doc has a <b>home region</b> where its OT leader and op log live. <b>Spanner</b> holds globally consistent metadata and ACL tuples, with a doc\'s comments, revisions, snapshots and blobs <code>INTERLEAVE</code>d under it. Cells bound the blast radius; the op log is replicated synchronously across 3 zones and asynchronously to a paired region.',
    stats: [{ label: 'docs', value: '20 B+' }, { label: 'op log growth', value: '~55 TB/day' }, { label: 'RPO (region loss)', value: '~seconds', tone: 'warn' }, { label: 'RPO-0 docs commit', value: '+60–100 ms', tone: 'warn' }],
    ddl: [{ t: 'Spanner DDL (interleaved by DocId)', lang: 'sql', code: `CREATE TABLE Documents (
  DocId        STRING(36) NOT NULL,          -- UUIDv4: random => no hot split
  OwnerId      INT64 NOT NULL,
  Title        STRING(MAX),
  HomeRegion   STRING(32) NOT NULL,          -- 'europe-west1' (residency policy)
  CellId       STRING(32) NOT NULL,          -- 'eu-w1-c3'
  SnapshotRev  INT64 NOT NULL,
  UpdatedAt    TIMESTAMP OPTIONS (allow_commit_timestamp = true),
  DeletedAt    TIMESTAMP,
) PRIMARY KEY (DocId);

CREATE TABLE Comments (
  DocId STRING(36) NOT NULL, CommentId STRING(36) NOT NULL,
  ParentId STRING(36), AuthorId INT64 NOT NULL, Anchor JSON, Body STRING(MAX), Resolved BOOL,
  CreatedAt TIMESTAMP OPTIONS (allow_commit_timestamp = true),
) PRIMARY KEY (DocId, CommentId), INTERLEAVE IN PARENT Documents ON DELETE CASCADE;

CREATE TABLE Snapshots (DocId STRING(36) NOT NULL, Rev INT64 NOT NULL, ObjectKey STRING(MAX), Bytes INT64)
  PRIMARY KEY (DocId, Rev DESC), INTERLEAVE IN PARENT Documents ON DELETE CASCADE;
CREATE TABLE DocRevisions (DocId STRING(36) NOT NULL, Rev INT64 NOT NULL, Name STRING(MAX), CreatedBy INT64)
  PRIMARY KEY (DocId, Rev DESC), INTERLEAVE IN PARENT Documents ON DELETE CASCADE;
CREATE TABLE Blobs (DocId STRING(36) NOT NULL, BlobId STRING(36) NOT NULL, ObjectKey STRING(MAX), Sha256 BYTES(32))
  PRIMARY KEY (DocId, BlobId), INTERLEAVE IN PARENT Documents ON DELETE CASCADE;
CREATE TABLE HistoryChunks (DocId STRING(36) NOT NULL, FromRev INT64 NOT NULL, ToRev INT64, ObjectKey STRING(MAX))
  PRIMARY KEY (DocId, FromRev), INTERLEAVE IN PARENT Documents ON DELETE CASCADE;

CREATE TABLE RelationTuples (                 -- Zanzibar runs on Spanner
  Namespace STRING(64) NOT NULL, ObjectId STRING(64) NOT NULL,
  Relation STRING(64) NOT NULL, Subject STRING(128) NOT NULL,
  CommitTs TIMESTAMP NOT NULL OPTIONS (allow_commit_timestamp = true),   -- zookie
) PRIMARY KEY (Namespace, ObjectId, Relation, Subject);

CREATE TABLE UserDocs (
  UserId INT64 NOT NULL, DocId STRING(36) NOT NULL, Role STRING(16), Title STRING(MAX),
  OwnerName STRING(MAX), LastOpenedAt TIMESTAMP, SharedAt TIMESTAMP,
) PRIMARY KEY (UserId, DocId);              -- UserId must not be monotonic (bit-reversed sequence)
CREATE INDEX UserDocsByRecent ON UserDocs (UserId, LastOpenedAt DESC) STORING (Title, Role, OwnerName);

CREATE TABLE DocRoutes (DocId STRING(36) NOT NULL, SessionServer STRING(64), Epoch INT64 NOT NULL,
  HomeRegion STRING(32), LeaseExpiresAt TIMESTAMP) PRIMARY KEY (DocId);

CREATE CHANGE STREAM DocEvents FOR Comments, RelationTuples, Documents(Title, DeletedAt);` },
    { t: 'Regional op log + replication policy', lang: 'yaml', code: `op_log:
  europe-west1:                 # home region of EU docs
    store: bigtable             # (or Spanner regional instance)
    clusters: [europe-west1-b, europe-west1-c, europe-west1-d]   # sync quorum: ack after 2 of 3 zones
    replicate_async_to: europe-north1                            # RPO ≈ replication lag (0.5–2 s)
  us-east4:
    clusters: [us-east4-a, us-east4-b, us-east4-c]
    replicate_async_to: us-central1
rpo0_docs:                      # opt-in (legal, finance): commit waits for the paired region too
  extra_commit_latency_ms: 60-100
residency:
  eu_orgs: { allowed_regions: [europe-west1, europe-north1] }` }],
    q: [
      ['Open doc', 'Edge → DocRoutes (stale read ≤ 10 s, epoch verified by the session server) → home region → Snapshots (interleaved) → regional ReadRows', 'PK DocId', '+1 cross-region RTT for far users (~85 ms EU↔US-east); metadata reads served from a local Spanner replica'],
      ['Commit op (fenced)', 'regional MutateRow + head CAS, quorum of 3 zones', 'row key', '~5–10 ms in-region; RPO-0 docs +60–100 ms'],
      ['List recent', 'SELECT DocId, Title, Role FROM UserDocs@{FORCE_INDEX=UserDocsByRecent} WHERE UserId=@me ORDER BY LastOpenedAt DESC LIMIT 20', 'UserDocsByRecent', 'Stale read (exact_staleness 10 s) from the nearest replica: ~5 ms, no leader round trip'],
      ['Share / ACL', 'ONE read-write txn: INSERT RelationTuples + INSERT UserDocs; commit ts = zookie', 'PK', '~10–20 ms commit (multi-region Paxos) — but no dual write and no new-enemy race'],
      ['Version history', 'SELECT Rev, Name FROM DocRevisions WHERE DocId=@d ORDER BY Rev DESC LIMIT 50 (same split as the doc) + HistoryChunks', 'interleaved PK', 'Co-located with the parent row → 1 split'],
      ['Add comment', 'INSERT Comments (interleaved) → change stream → notifications', 'interleaved PK', 'No outbox table: the change stream is the outbox'],
    ],
    sizes: [['Spanner Documents + interleaved children', '20 B docs', '~60 TB', 'splits auto-balance by DocId range'], ['RelationTuples', '~100 B', '~10 TB', '—'], ['UserDocs', '~50 B', '~7.5 TB', '—'], ['Op log (all home regions)', '~450 B ops/day', '~55 TB/day raw; hot 30 d ≈ 1.6 PB (+ async replicas)', 'cold ~5.5 TB/day after compaction'], ['GCS snapshots + history', '—', '~0.8 PB + ~2 PB/yr', 'dual-region buckets']],
    breaks: { metric: 'What you watch now: Spanner commit p99, cross-region RPO lag, cost per doc per month', html: 'Nothing "breaks" on a growth curve any more — you add cells. The risks become <b>operational</b>: a region failover that loses the last seconds of async ops, a cell that gets too hot, a residency violation, a schema change across 20 B rows.' },
    mig: [
      { title: 'Add a cell', html: 'Provision a new S4-sized stack in a region, register it in the cell directory, assign <b>new</b> docs to it first (no data movement).' },
      { title: 'Move a doc between cells / home regions', html: 'Owner drains (commits paused ~200 ms) → copy tail ops → new owner takes the lease with <b>epoch + 1</b> in the target → update <code>DocRoutes.HomeRegion</code> → clients resync. Old copy kept read-only for a week.' },
      { title: 'Schema changes at 20 B rows', html: 'Spanner online DDL (backfilled indexes), expand/contract only, never rename in place; long-running backfills throttled on CPU.' },
    ],
  };

  /* ================================================================== */
  /* Sections                                                            */
  /* ================================================================== */
  const S = {};
  S.intro = () => `
    <h2>The running example: one doc, three people</h2>
    <p>Every table on this page shows the <b>same document</b> at every stage, so you can compare like for like.
    Doc <code>${DS}</code> "Q3 Launch Plan" starts as <code>"Launch plan draft"</code> at rev 1.</p>
    <div class="dx-clients">
      <div class="dx-client"><div class="who" style="color:${U[42].col}">Alice · user 42 · owner</div><div class="small muted">types "Hi " at the start, then appends</div></div>
      <div class="dx-client"><div class="who" style="color:${U[77].col}">Bob · user 77 · editor</div><div class="small muted">deletes the word "draft" — at the same moment</div></div>
      <div class="dx-client"><div class="who" style="color:${U[105].col}">Carol · user 105 · no access yet</div><div class="small muted">gets shared as commenter, opens, comments</div></div>
    </div>
    ${c.steps([
      { title: 'Alice types "Hi "', html: 'An insert op at position 0.' },
      { title: 'Bob deletes "draft" concurrently', html: 'His op was based on the revision <i>before</i> Alice\'s — the server must transform it (S1+) or it clobbers her (S0).' },
      { title: 'Alice shares with Carol (commenter) → Carol opens → Carol comments', html: 'ACL write, ACL check, open path, comment + notification.' },
      { title: 'Snapshot', html: 'Compaction point for fast opens.' },
    ])}
    <h3>The six stages at a glance</h3>
    <div class="atlas-sum">${STAGES.map((x, i) => `<a href="javascript:void 0" data-go="${i}"><b>${x.k}</b>${esc(x.name)}<br><span class="dim">${x.docs} docs · ${x.w}</span></a>`).join('')}</div>
    ${c.table(['Stage', 'Where the data lives', 'Biggest thing', 'Shard / partition key', 'Breaks when…'], [
      ['<b>S0</b>', 'Postgres on the app VM', '<code>documents</code> 30 MB', '—', 'two people edit (lost update)'],
      ['<b>S1</b>', 'Postgres: op log + snapshots + ACL', '<code>doc_operations</code> +3.6 GB/day', '—', 'the one app box dies / is deployed'],
      ['<b>S2</b>', 'PG primary + 2 replicas, Redis, GCS blobs', 'op log ~6.6 TB/month', 'PG hash partitions by <code>doc_id</code> (16)', 'primary hits ~60 K writes/s, vacuum, replica lag'],
      ['<b>S3</b>', 'sharded SQL · Bigtable · GCS · authz · Kafka · ES', 'Bigtable +1.5 TB/day', '<code>doc_id</code> (64 shards), <code>user_id</code> for user_docs, row key <code>{doc_id}#{rev}</code>', 'hot docs, sockets on OT boxes, cost'],
      ['<b>S4</b>', '+ tiering, routing table, caches', 'hot 450 TB / cold 550 TB/yr', '256 shards · tablets by row key', 'users far away, region outage'],
      ['<b>S5</b>', 'Spanner (global) + regional op logs + cells', '~55 TB/day of ops', '<code>DocId</code> (interleaved), home region, cell', 'you add cells instead'],
    ])}
    ${c.callout('key', 'The one-sentence story', 'Store <b>what happened</b> (ops) instead of <b>what it looks like</b> (content) → put each <b>shape</b> of data in the store built for it → add <b>tiers, routes and caches</b> → pin each doc to a <b>home region</b>. Every step is an <i>online</i> migration: expand, dual-write, backfill, shadow-read, cut over, contract.')}
  `;

  S.explorer = () => `
    <h2>Lab 1 · Stage DB explorer</h2>
    ${c.lab('Stage DB explorer — watch the rows change', 'Pick a stage, then press the actions. Every statement the server runs is shown on the right (blue = read, white = write, red = rejected, purple = async consumer). New rows flash green, updated rows amber, and the touched tables glow orange on the store map.', `
      <div class="controls">
        <span class="dx-stagebar" id="dx-stages">${STAGES.map((x, i) => `<button class="btn btn-sm" id="dx-s${i}" data-s="${i}" title="${esc(x.name)}">${x.k}</button>`).join('')}</span>
        <span class="small muted" id="dx-sname"></span>
        <label id="dx-vwrap" class="small"><input type="checkbox" id="dx-vcheck"> optimistic <code>version</code> check</label>
      </div>
      <div class="dx-acts">
        <button class="btn btn-sm" id="dx-alice">⌨️ Alice types</button>
        <button class="btn btn-sm" id="dx-bob">✂️ Bob deletes a word</button>
        <button class="btn btn-sm" id="dx-open">📂 Carol opens doc</button>
        <button class="btn btn-sm" id="dx-share">🔗 Share with Carol</button>
        <button class="btn btn-sm" id="dx-comment">💬 Carol comments</button>
        <button class="btn btn-sm" id="dx-snap">📸 Snapshot</button>
        <button class="btn btn-sm" id="dx-retry">🔁 Retry last op</button>
        <button class="btn btn-sm" id="dx-zombie">🧟 Stale owner writes</button>
        <button class="btn btn-sm btn-primary" id="dx-play">▶ Play the script</button>
        <button class="btn btn-sm btn-ghost" id="dx-reset">Reset</button>
      </div>
      <div id="dx-banner"></div>
      <div class="dx-clients" id="dx-clients"></div>
      <div class="dx-erdwrap" id="dx-erd"></div>
      <div class="dx-main">
        <div class="dx-stores" id="dx-stores"></div>
        <div><div class="small muted" style="margin-bottom:4px">Statements, newest first</div><div class="dx-log" id="dx-log"></div></div>
      </div>`)}
  `;

  S.stage = (i) => {
    const d = SQ[i], x = STAGES[i];
    const s = scripted(i);
    const scriptLabel = i === 0 ? 'Alice types "Hi " and autosaves → Bob deletes "draft" in his stale tab and autosaves → Bob reloads' : 'Alice types "Hi " → Bob deletes "draft" (concurrently) → share with Carol → Carol opens → Carol comments → snapshot';
    return `
    <h2 id="db-s${i}">${x.k} · ${esc(x.name)}</h2>
    <p>${d.lead}</p>
    ${c.stats(d.stats)}
    ${erdSVG(i)}
    ${ERD_LEGEND}
    ${c.tabs([
      { label: '📜 DDL', html: d.ddl.map((b) => c.code(b.code, { lang: b.lang, title: b.t })).join('') },
      { label: '🧾 Sample rows', html: `<p class="small muted">State after: ${esc(scriptLabel)}.</p><div class="dx-stores two">${renderViewsHTML(s)}</div>
          ${c.details('Every statement the script ran at ' + x.k + ' (' + s.log.length + ')', '<div class="dx-log" style="max-height:420px">' + renderLogHTML(s.log) + '</div>')}` },
      { label: '🔍 Queries & indexes', html: c.table(['Operation', 'Exact query', 'Index', 'Cost'], d.q.map((r) => [`<b>${r[0]}</b>`, `<code class="small">${r[1]}</code>`, `<code>${r[2]}</code>`, r[3]])) },
      { label: '📏 Size & what breaks', html: c.table(['Table / store', 'Rows', 'Size', 'Growth / notes'], d.sizes) + c.callout('danger', 'What breaks: ' + d.breaks.metric, d.breaks.html) },
      { label: i < 5 ? `🚚 Migration → S${i + 1}` : '🚚 Beyond S5', html: c.steps(d.mig) },
    ])}`;
  };

  S.planner = () => `
    <h2>Lab 2 · Query planner & cost</h2>
    <p>Same question, different stage: which shards, partitions and regions does it touch? A query that hits <b>one</b> shard stays fast as you grow; a <b>scatter-gather</b> gets slower with every shard you add, because its latency is the <i>slowest</i> of N.</p>
    ${c.lab('Where does this query go?', 'Choose a query and a stage, then run 2,000 simulated requests. Orange cells are the shards / tablets / splits touched. Try "Shared with me" at S3 with and without the user_docs index.', `
      <div class="controls">
        <label>Query <select id="qp-q">
          <option value="open">Open doc</option><option value="commit">Commit op (fenced)</option><option value="recent">List "Recent"</option>
          <option value="shared">"Shared with me"</option><option value="check">ACL check (socket join)</option><option value="history">Load version history</option>
          <option value="comment">Add comment</option><option value="search">Search "launch"</option></select></label>
        <label>Stage <select id="qp-stage">${STAGES.map((x, i) => `<option value="${i}"${i === 3 ? ' selected' : ''}>${x.k}</option>`).join('')}</select></label>
        <label><input type="checkbox" id="qp-idx" checked> by-user index <span class="dim small">(doc_acl_by_principal · user_docs)</span></label>
        <label><input type="checkbox" id="qp-cache" checked> caches</label>
        <label>Client <select id="qp-region"><option value="home">in the doc's home region</option><option value="far">another continent</option><option value="rpo0">home region, RPO-0 doc</option></select></label>
        <button class="btn btn-primary btn-sm" id="qp-run">Run 2,000 requests</button>
      </div>
      <div class="qp-lanes" id="qp-lanes"></div>
      <div class="qp-plan" id="qp-plan"></div>
      ${c.stats([{ label: 'shards / partitions touched', value: '–', id: 'qp-fan' }, { label: 'sequential round trips', value: '–', id: 'qp-rt' }, { label: 'p50', value: '–', id: 'qp-p50' }, { label: 'p99', value: '–', id: 'qp-p99' }, { label: 'rows read', value: '–', id: 'qp-rows' }])}
      <canvas id="qp-hist" style="height:180px"></canvas>`)}
  `;

  S.calc = () => `
    <h2>Lab 3 · Op-log growth & compaction</h2>
    <p>The op log is the biggest thing you store. Three knobs decide the bill and the doc-open time: <b>how long ops stay hot</b>, <b>how aggressively old history is compacted</b>, and <b>how often you snapshot</b>.</p>
    ${c.lab('Op-log growth & compaction calculator', 'Pick a stage preset, then move the knobs. The top chart is storage over one year (untiered vs tiered); the bottom chart is the snapshot trade-off: frequent snapshots make opens cheap but cost write bandwidth.', `
      <div class="controls">
        <label>Preset <select id="oc-stage">${STAGES.slice(1).map((x, i) => `<option value="${i + 1}"${i + 1 === 3 ? ' selected' : ''}>${x.k} · ${x.w}</option>`).join('')}</select></label>
      </div>
      <div class="calc-grid">
        <label>Peak op msgs/s <input type="range" id="oc-peak" min="0" max="100" value="56"><span class="control-val" id="oc-peak-v"></span></label>
        <label>avg / peak <input type="range" id="oc-ratio" min="10" max="80" value="35"><span class="control-val" id="oc-ratio-v"></span></label>
        <label>Bytes per stored op <input type="range" id="oc-bytes" min="40" max="400" step="10" value="120"><span class="control-val" id="oc-bytes-v"></span></label>
        <label>Hot retention (days) <input type="range" id="oc-ret" min="1" max="365" value="30"><span class="control-val" id="oc-ret-v"></span></label>
        <label>Cold size (% of raw) <input type="range" id="oc-comp" min="1" max="100" value="10"><span class="control-val" id="oc-comp-v"></span></label>
        <label>Snapshot every N ops <input type="range" id="oc-snap" min="50" max="5000" step="50" value="500"><span class="control-val" id="oc-snap-v"></span></label>
        <label>Hot replication factor <input type="range" id="oc-rf" min="1" max="5" value="3"><span class="control-val" id="oc-rf-v"></span></label>
      </div>
      ${c.stats([{ label: 'ops / day', value: '–', id: 'oc-ops' }, { label: 'raw op log / day', value: '–', id: 'oc-raw' }, { label: 'hot tier (× RF)', value: '–', id: 'oc-hot' }, { label: 'cold tier after 1 yr', value: '–', id: 'oc-cold' }, { label: 'untiered after 1 yr (× RF)', value: '–', id: 'oc-untier' }])}
      ${c.stats([{ label: 'snapshots / day', value: '–', id: 'oc-snaps' }, { label: 'snapshot writes / day', value: '–', id: 'oc-snapb' }, { label: 'avg tail replayed on open', value: '–', id: 'oc-tail' }, { label: 'bytes read per open', value: '–', id: 'oc-openb' }, { label: 'open: storage + replay', value: '–', id: 'oc-openms' }])}
      <canvas id="oc-chart" style="height:200px"></canvas>
      <canvas id="oc-chart2" style="height:190px;margin-top:8px"></canvas>
      <div id="oc-note" class="small muted" style="margin-top:6px"></div>`)}
  `;

  S.rowkey = () => `
    <h2>Lab 4 · Bigtable row-key designer</h2>
    <p>Bigtable (and HBase, and Spanner) store rows <b>sorted by key</b> and split the key space into contiguous <b>tablets</b>. The row key therefore decides two things at once: <b>which server takes each write</b> and <b>whether "open doc" is one scan or a full-table scan</b>.</p>
    ${c.lab('Row-key designer: hotspots vs scans', 'Choose a key design and watch per-tablet load (capacity ~10 K writes/s per tablet server). Turn on auto-split and see which designs it can rescue. Toggle a viral doc to see why a hot doc is a compute problem, not a storage one.', `
      <div class="controls">
        <label>Row key <select id="rk-key">
          <option value="good">{doc_id UUIDv4}#{rev:020}  ✓ canonical</option>
          <option value="ts">{timestamp_ms}#{doc_id}</option>
          <option value="seq">{doc_seq BIGSERIAL}#{rev:020}</option>
          <option value="rev">{rev:020}#{doc_id}</option>
          <option value="salt">{hash(doc_seq)%64}#{doc_seq}#{rev:020}</option>
          <option value="unpad">{doc_id}#{rev}  (no zero-padding)</option></select></label>
        <label>Writes/s <input type="range" id="rk-rate" min="10" max="200" value="60"><span class="control-val" id="rk-rate-v"></span></label>
        <label>Tablets <input type="range" id="rk-tab" min="4" max="32" value="16"><span class="control-val" id="rk-tab-v"></span></label>
        <label><input type="checkbox" id="rk-split"> auto-split hot tablets</label>
        <label><input type="checkbox" id="rk-viral"> viral doc (100 editors)</label>
        <button class="btn btn-sm btn-ghost" id="rk-reset">Reset tablets</button>
      </div>
      <canvas id="rk-chart" style="height:210px"></canvas>
      ${c.stats([{ label: 'hottest tablet', value: '–', id: 'rk-max' }, { label: 'skew (max / avg)', value: '–', id: 'rk-skew' }, { label: 'tablets', value: '–', id: 'rk-n' }, { label: 'open doc read', value: '–', id: 'rk-scan' }, { label: 'rev order on scan', value: '–', id: 'rk-order' }])}
      <div class="grid-2"><div><div class="small muted">Last keys written (sorted order matters)</div><div class="rk-keys" id="rk-keys"></div></div><div id="rk-verdict" class="small"></div></div>`)}
  `;

  S.playbook = () => `
    <h2>The online migration playbook</h2>
    <p>Every arrow between stages above is the same six-step dance. Editing never stops, so there is no maintenance window — only <b>reversible</b> steps, each with a <b>verification gate</b>.</p>
    ${c.diagram(`
 time ──────────────────────────────────────────────────────────────────────────────────────▶
  ① EXPAND        ② DUAL-WRITE          ③ BACKFILL          ④ SHADOW READ        ⑤ CUT OVER       ⑥ CONTRACT
  new schema      old = source of truth  copy history,       read both, compare   flip the source   stop old writes,
  (additive only) new = shadow copy      idempotent, resumable checksums → 0 diffs  per doc / % / cell drop old store
                                                                                    (epoch bump)      after N clean days
  rollback: drop   rollback: stop         rollback: truncate  rollback: nothing    rollback: flip    point of no return
  new stuff        shadow writes          new store                                back next epoch`, 'Each step can be undone until ⑥. Gate every step on a metric, not on a calendar.')}
    ${c.table(['Step', 'Op log PG → Bigtable (S2→S3)', 'Gate to move on'], [
      ['① Expand', 'Create Bigtable <code>doc_ops</code>; add <code>documents.oplog_store</code> (default <code>\'pg\'</code>)', 'schema deployed, no traffic change'],
      ['② Dual-write', 'Owner commits to PG (ack) then writes Bigtable async; failures go to a retry queue', 'shadow write error rate &lt; 0.01 %, lag p99 &lt; 1 s'],
      ['③ Backfill', 'Batch job copies ops with rev ≤ the doc\'s head at job start; same key + cell ts ⇒ idempotent', '100 % docs backfilled; job checkpoint = last doc_id'],
      ['④ Shadow read', 'Every open rebuilds from both; compare sha256 of the model at head', '0 mismatches for 7 days on 100 % of opens'],
      ['⑤ Cut over', 'Per doc at owner hand-off: epoch + 1, <code>oplog_store = \'bigtable\'</code>; ack after Bigtable head CAS', '1 % → 10 % → 50 % → 100 %, SLOs green at each step'],
      ['⑥ Contract', 'Stop PG op writes; archive partitions to GCS; drop', '7 clean days at 100 %'],
    ])}
    ${c.code(`# backfill + verify one doc (Python). Idempotent: safe to re-run after a crash.
import hashlib, json

def backfill_doc(pg, bt, doc_id):
    head = pg.fetchval("SELECT head_rev FROM documents WHERE id = %s", doc_id)
    last = 0
    while last < head:
        rows = pg.fetch("""SELECT rev, author_id, client_id, client_seq, op, owner_epoch_at_commit
                           FROM doc_operations WHERE doc_id = %s AND rev > %s AND rev <= %s
                           ORDER BY rev LIMIT 1000""", doc_id, last, head)
        muts = []
        for r in rows:
            key = "%s#%020d" % (doc_id, r.rev)
            muts.append((key, {"o:author": r.author_id, "o:client_id": r.client_id,
                               "o:client_seq": r.client_seq, "o:op": encode(r.op)},
                         r.owner_epoch_at_commit * 1000))   # same cell ts the live path uses
        bt.mutate_rows(muts)                                   # same key+ts => overwrite is a no-op
        last = rows[-1].rev
    return verify_doc(pg, bt, doc_id, head)

def verify_doc(pg, bt, doc_id, head):
    a = rebuild(pg_snapshot(pg, doc_id), pg_ops(pg, doc_id, head))
    b = rebuild(pg_snapshot(pg, doc_id), bt_ops(bt, doc_id, head))
    ok = hashlib.sha256(json.dumps(a).encode()).digest() == hashlib.sha256(json.dumps(b).encode()).digest()
    metrics.incr("backfill.verify." + ("ok" if ok else "mismatch"))
    return ok`, { lang: 'python', title: 'backfill_oplog.py' })}
    ${c.callout('warn', 'The three rules that prevent migration outages', '<b>1.</b> Additive changes only until cut-over (no renames, no NOT NULL without default, no type changes in place). <b>2.</b> Every DDL on a hot table runs with <code>lock_timeout</code> and <code>CONCURRENTLY</code> / an online-DDL tool. <b>3.</b> The cut-over for the op log happens <b>at an ownership boundary</b> (epoch bump) so no op is ever half in one store and half in the other.')}
  `;

  S.dialogue = () => `
    <h2>Interview deep dive: "design the storage layer"</h2>
    ${c.dialogue([
      { who: 'i', text: 'We have the collab servers. Walk me through where the data lives.' },
      { who: 'bad', text: 'One big Postgres with a <code>documents</code> table storing the content as JSON, plus read replicas and Redis in front.' },
      { who: 'note', text: 'It names products, not access patterns. Storing content means every keystroke rewrites ~100 KB and two writers clobber each other.' },
      { who: 'c', text: 'Four shapes of data, four access patterns. <b>Ops</b>: append-only, ~120 B each, written at op rate, read as a range per doc on open — that\'s a log keyed <code>(doc_id, rev)</code>. <b>Snapshots</b>: ~100 KB blobs written every 500 ops — object storage with pointer rows. <b>Metadata + ACL</b>: small, relational, transactional, read on every open — SQL keyed by <code>doc_id</code>. <b>Per-user lists</b> ("Recent", "Shared with me"): keyed by <code>user_id</code> — a derived index. At S1–S2 all four fit one Postgres; I split them at S3 when the op log alone is ~1.5 TB/day.' },
      { who: 'i', text: 'Why not store the whole doc each time? Disks are cheap.' },
      { who: 'c', text: 'Disk is the least of it. Rewriting 100 KB per keystroke batch is ~800× write amplification (100 KB / 120 B), it can\'t merge concurrent edits, and you lose the history that version history, undo, comment anchors and client resync all need. The op log <i>is</i> the source of truth; the snapshot is a cache of "replay up to rev N".' },
      { who: 'i', text: 'OK, why not one big Postgres forever? People run 50 TB Postgres.' },
      { who: 'c', text: 'At S2 the numbers say no: 30 K op inserts + 30 K head updates per second on one primary is ~50 MB/s of WAL, replicas lag seconds, 30 K updates/s on <code>documents</code> outrun autovacuum, and the op table grows 6.6 TB a month. One primary is also one failure domain and one restore that takes a day. I\'d keep Postgres for metadata — sharded — and move the op log to a store designed for sorted appends.' },
      { who: 'i', text: 'Why not MongoDB — one document per doc, push ops into an array?' },
      { who: 'bad', text: 'Mongo is web-scale and schemaless, so it fits documents.' },
      { who: 'note', text: 'Buzzwords instead of the write pattern. Ask: what is the unit of write, and does it grow?' },
      { who: 'c', text: 'A growing array inside one 16 MB BSON document is the S0 problem with extra steps: every push rewrites a growing doc, it hits the size cap on busy docs, and concurrent pushes serialize on one document lock. If I used Mongo I\'d model one <i>op per document</i> with a compound index <code>{doc_id: 1, rev: 1}</code> — which is just a wide-column log. The word "document" in "Google Docs" is not a reason to pick a document database.' },
      { who: 'i', text: 'How do you guarantee revisions are gap-free without transactions in Bigtable?' },
      { who: 'c', text: 'One writer per doc — the owner — plus a conditional write. The op row <code>{doc}#{rev:020}</code> is written first with cell timestamp = owner epoch, then <code>CheckAndMutateRow</code> on <code>{doc}#head</code>: "if state = e42|rev 1042, set e42|rev 1043". Only a matched CAS is acked. A stale owner fails the CAS, and its stray op cell is shadowed by the newer epoch. In Cassandra the same is an LWT on a head row.' },
      { who: 'i', text: '"Shared with me" — your ACLs are keyed by doc. How is that not a scatter-gather?' },
      { who: 'c', text: 'It is, unless I build the reverse index. <code>user_docs</code> keyed by <code>user_id</code>, maintained from <code>acl-changes</code>. It\'s eventually consistent by a second or two, which is fine for a list; the actual <i>access check</i> never uses it — it goes to the authz service with a zookie, so a stale list can never grant access.' },
      { who: 'i', text: 'Why Spanner at S5? You already have sharded SQL.' },
      { who: 'c', text: 'Three things I can\'t do cleanly on regional shards: a <b>global</b> namespace of 20 B docs with residency (placement per row), <b>cross-entity transactions</b> — "write tuple + user_docs row" atomically, which kills the dual-write and the new-enemy race — and <b>externally consistent zookies</b> from TrueTime commit timestamps. I don\'t put the op log in multi-region Spanner: a 60–100 ms commit per op is the wrong trade for typing. The op log stays regional in the doc\'s home region.' },
      { who: 'i', text: 'Last one: what would make you change the op-log store?' },
      { who: 'c', text: 'If p99 doc size grew 10× (huge docs) I\'d chunk the doc model and snapshot per chunk; if most traffic became offline/peer-to-peer I\'d revisit CRDT update logs (see <a href="#/crdts">CRDTs</a>). The key design — append-only log per doc, single writer, epoch-fenced — survives both.' },
    ], 'Mock interview — staff candidate on the storage layer')}
    ${c.callout('tip', 'What the interviewer is scoring', 'Data shapes before products · numbers that force each split · the fencing story at the storage layer · a reverse index instead of scatter-gather · knowing which data must <i>not</i> go global · migrations that are online and reversible.')}
  `;

  S.scenarios = () => `
    <h2>When the database bites: scenarios</h2>
    ${c.scenario({
      title: 'Hot tablet: an "ops by time" table keyed by timestamp', severity: 'high',
      context: 'S3. The audit team adds a Bigtable table <code>ops_by_time</code> with row key <code>{ts_ms}#{doc_id}#{rev}</code> so they can scan "everything in the last hour". It is written on every commit (400 K/s).',
      symptoms: ['One Bigtable node at 100 % CPU, others at 15 %', 'Commit p99 jumps from 8 ms to 900 ms because the commit path writes the audit row synchronously', 'Key Visualizer shows a single bright diagonal stripe at the end of the key space'],
      rootCause: 'Monotonically increasing keys always sort after every existing key, so <b>every</b> write lands on the last tablet. Splitting it does not help: the new last tablet inherits all future writes.',
      impact: 'Editing latency SLO breached for all docs, because a non-critical table shared the commit path.',
      solutions: [
        { name: 'Field-promote + salt', how: 'Key <code>{hash(doc_id)%64}#{ts_ms}#{doc_id}#{rev}</code>; time-range scans become 64 parallel range scans.', pros: ['Writes spread evenly', 'Still time-ordered within a bucket'], cons: ['Readers fan out ×64'], when: 'You truly need time-ordered scans.' },
        { name: 'Derive from the change stream', how: 'Don\'t write audit rows on the commit path at all; consume <code>doc-changes</code> and write to a time-partitioned warehouse (BigQuery/Parquet by hour).', pros: ['Commit path untouched', 'Cheap columnar scans'], cons: ['Minutes of delay'], when: 'Audit / analytics — almost always.' },
      ],
      takeaway: 'Never lead a Bigtable/HBase/Spanner key with a timestamp or sequence. And keep non-critical writes off the commit path.',
    })}
    ${c.scenario({
      title: 'Vacuum can\'t keep up: documents bloat at S2', severity: 'high',
      context: 'S2, 30 K commits/s. Each commit also runs <code>UPDATE documents SET head_rev = …</code>. A data scientist runs a 6-hour report on a replica with <code>hot_standby_feedback = on</code>.',
      symptoms: ['<code>documents</code> grows from 6 GB to 140 GB; <code>n_dead_tup</code> in the hundreds of millions', 'PK lookups on documents get slower (index bloat), commit p99 doubles', '<code>age(datfrozenxid)</code> climbing → wraparound warnings'],
      rootCause: 'Every UPDATE writes a new tuple version. The long replica query pins the xmin horizon via hot_standby_feedback, so autovacuum cannot remove dead tuples; non-HOT updates also bloat every index.',
      impact: 'Latency creep, then a forced anti-wraparound vacuum at the worst time; worst case the DB refuses writes to prevent wraparound.',
      solutions: [
        { name: 'Make updates HOT and vacuum aggressive', how: '<code>fillfactor = 70</code> so the new tuple fits on the same page, keep <code>head_rev</code> out of every index, and per-table autovacuum: <code>scale_factor = 0.01</code>, higher cost limit.', code: { lang: 'sql', code: "ALTER TABLE documents SET (fillfactor = 70, autovacuum_vacuum_scale_factor = 0.01, autovacuum_vacuum_cost_limit = 2000);\nSELECT relname, n_dead_tup, n_tup_hot_upd::float / nullif(n_tup_upd,0) AS hot_ratio FROM pg_stat_user_tables WHERE relname = 'documents';" }, pros: ['No schema change'], cons: ['Buys time, not scale'], when: 'Immediately.' },
        { name: 'Kill the xmin pin', how: 'Analytics off the OLTP replicas (CDC → warehouse), <code>statement_timeout</code> on replicas, alert on <code>backend_xmin</code> age.', pros: ['Removes the root cause'], cons: ['A new pipeline'], when: 'Always.' },
        { name: 'Stop updating per op', how: 'Batch: the owner updates <code>head_rev</code> once per ~100 ms per doc (the op rows already carry rev), or move the head to the op store (S3 head row).', pros: ['30× fewer updates'], cons: ['Head in SQL becomes a hint'], when: 'On the way to S3.' },
      ],
      takeaway: 'In Postgres a hot UPDATE path is a garbage-collection problem. Measure HOT ratio and xmin age, not just QPS.',
    })}
    ${c.scenario({
      title: 'Schema migration takes editing down', severity: 'critical',
      context: 'S2. An engineer runs <code>ALTER TABLE doc_operations ADD COLUMN op_v2 JSONB NOT NULL DEFAULT \'{}\'::jsonb</code> plus <code>CREATE UNIQUE INDEX … ON doc_operations (…)</code> (not CONCURRENTLY) at 14:00.',
      symptoms: ['All commits hang; collab servers time out acks; clients show "Trying to reconnect…"', '<code>pg_stat_activity</code>: hundreds of sessions <code>wait_event = relation lock</code> behind one ALTER', 'Connection pool exhausted within seconds'],
      rootCause: 'The ALTER/CREATE INDEX needs a strong lock; it queues behind a long-running transaction, and <b>every new commit queues behind the ALTER</b> (lock queue is FIFO). Non-concurrent index build blocks writes for the whole build on a multi-TB table.',
      impact: 'Global editing outage for 11 minutes; clients kept ops locally (offline queue) so no acked data was lost, but SLO budget gone for the quarter.',
      solutions: [
        { name: 'Guard every DDL', how: '<code>SET lock_timeout = \'2s\'</code> and retry with backoff; <code>CREATE INDEX CONCURRENTLY</code>; add columns nullable / with constant default (metadata-only), backfill in batches, then add constraints as <code>NOT VALID</code> + <code>VALIDATE</code>.', code: { lang: 'sql', code: "SET lock_timeout = '2s';\nALTER TABLE doc_operations ADD COLUMN op_v2 JSONB;            -- instant\nCREATE UNIQUE INDEX CONCURRENTLY doc_ops_v2_uq ON doc_operations (doc_id, client_id, client_seq);\n-- backfill op_v2 in 10K-row batches, then:\nALTER TABLE doc_operations ADD CONSTRAINT op_v2_nn CHECK (op_v2 IS NOT NULL) NOT VALID;\nALTER TABLE doc_operations VALIDATE CONSTRAINT op_v2_nn;   -- weak lock" }, pros: ['Fails fast instead of queueing the world'], cons: ['More steps'], when: 'Every DDL on a hot table.' },
        { name: 'Migration tooling + review', how: 'A migration linter in CI (blocks non-concurrent index, NOT NULL adds, type changes); online-DDL tools (pg_repack, gh-ost / Vitess online DDL); schedule on canary shard first.', pros: ['Systemic'], cons: ['Tooling to own'], when: 'From S2 on.' },
      ],
      takeaway: 'The danger of a DDL is not its duration — it\'s the lock queue it creates. lock_timeout + CONCURRENTLY + expand/contract.',
    })}
    ${c.scenario({
      title: 'Acked ops lost on failover (async replication)', severity: 'critical',
      context: 'S2. Postgres primary with async streaming replication. The primary\'s disk controller dies; the orchestrator promotes the replica, which was ~800 ms behind.',
      symptoms: ['Clients reconnect with <code>last_rev = 1050</code>, server head is 1043', 'Users report "my last sentence disappeared"', 'Some revs 1044–1050 get re-assigned to <i>different</i> ops → clients diverge'],
      rootCause: 'The server acked ops after a <b>local</b> fsync only. The ops never reached the replica. The promise "an acknowledged op is never lost" requires the ack to wait for a <b>replicated</b> write.',
      impact: 'Silent data loss for every doc edited in the last second, and rev collisions that break the OT invariant (same rev, different op).',
      solutions: [
        { name: 'Ack after a replicated write', how: '<code>synchronous_commit = remote_write</code> (or <code>on</code>) with <code>synchronous_standby_names = \'ANY 1 (r1, r2)\'</code>: +1–2 ms in-region. From S3 on, Bigtable/regional quorum gives this by default.', pros: ['RPO 0 in-region'], cons: ['Commit latency +1–2 ms; need 2 standbys so one can fail'], when: 'Always for the op log.' },
        { name: 'Client-side safety net', how: 'Clients keep acked ops until a snapshot covers them; on resync, if <code>client.last_rev &gt; server.head</code>, the server bumps the epoch and asks clients to re-submit ops above head as new ops.', pros: ['Recovers most lost edits'], cons: ['Ordering across clients may change'], when: 'Defense in depth.' },
      ],
      takeaway: 'Durability is defined at the ack. If you ack before replication, your RPO is your replication lag.',
    })}
  `;

  S.hard = () => `
    <h2>Hard follow-up questions</h2>
    ${c.details('Why keep <code>head_rev</code> at all? Isn\'t it just <code>max(rev)</code>?', '<p>In S1–S2 it\'s the <b>serialization point</b>: <code>UPDATE documents SET head_rev = n WHERE head_rev = n-1 AND owner_epoch = e</code> is the compare-and-set that makes revs gap-free and fences stale owners. <code>SELECT max(rev)</code> + insert races (two inserts both see 1042) unless you rely on the PK to reject the loser — which works for rev uniqueness but not for <b>fencing</b> (a stale owner with the next rev would win). From S3 the same role is played by the Bigtable <code>{doc}#head</code> row; the SQL column becomes a hint for list views.</p>')}
    ${c.details('Bigtable has no multi-row transactions. How are revs gap-free and never duplicated?', '<p>Single writer per doc (owner with a lease) + two writes in order: (1) the op row <code>{doc}#{rev:020}</code> with cell ts = epoch; (2) <code>CheckAndMutateRow({doc}#head, state == e|rev-1 → e|rev)</code>. Crash between (1) and (2)? The op row exists but head didn\'t move: the next owner (epoch+1) overwrites that rev with its own op at a higher cell ts, and readers take the newest cell. Readers only read up to <code>head</code>, so an orphan above head is invisible. No gaps (head moves by 1), no duplicates (the CAS has exactly one winner).</p>')}
    ${c.details('In Cassandra, how big should the op-log partition be?', '<p>Partition by <code>(doc_id, bucket)</code> with <code>bucket = rev / 10000</code>, clustering <code>rev ASC</code>. 10 K ops × 120 B ≈ 1.2 MB per partition — well under the ~100 MB guidance, and a doc open reads at most 2 partitions (snapshot bucket + tail). Without the bucket, a 5-year-old busy doc becomes a multi-GB partition that hurts compaction, repair and read latency. The head row is an LWT (<code>UPDATE … IF state = …</code>) — Paxos costs ~4 round trips, which is why many teams prefer Bigtable/Spanner for this exact shape.</p>')}
    ${c.details('GDPR: Carol asks to delete her account. What do you delete, in which stores?', '<p>Make a <b>deletion ledger</b> keyed by user, then fan out: SQL (users row, her comments → "Deleted user", ACL rows), authz tuples, user_docs, ES (her owned docs; reindex docs where she is a principal), Kafka (compacted topics: tombstone the key; time-retention topics age out within 7 days), caches (TTL), GCS (her own docs\' snapshots/history). The hard part is <b>ops she authored in other people\'s docs</b>: the text belongs to the doc owner, so you pseudonymize <code>author_id</code> → a per-user salt you then destroy ("crypto-shredding"). Backups: keep deletion ledger and re-apply on restore; backups expire by policy (e.g. 35 days).</p>')}
    ${c.details('Move one doc from us-east to europe-west (residency change) with zero downtime?', '<p>(1) Copy: backfill snapshot + ops ≤ head into the EU op log (idempotent, same keys). (2) Tail: a per-doc replicator follows new ops. (3) Hand-off: in one Spanner txn set <code>HomeRegion = \'europe-west1\'</code>, bump <code>Epoch</code>, new <code>SessionServer</code> — the US owner\'s next CAS fails (fenced), its clients reconnect and resync from <code>last_rev</code> in the EU. (4) Verify checksums at head, then delete the US rows. Users see a ~1 s reconnect; no op is lost because acks only came from the CAS.</p>')}
    ${c.details('Elasticsearch or user_docs got corrupted. How do you rebuild them?', '<p>Both are <b>derived</b> — that\'s the point. Replay the source: re-emit from the change stream if retention covers it, otherwise a batch job scans the source of truth (documents + tuples) and writes a <b>new</b> index (<code>docs_v2</code>), then switch an alias atomically. Keep the stream consumer running into both during the build; compare counts per user. Never rebuild "in place" — you lose the ability to roll back.</p>')}
    ${c.details('Bob is removed from a doc. "Shared with me" still shows it for 2 s. Bug?', '<p>No — the list is eventually consistent and the <b>open</b> path does a strongly consistent check (zookie ≥ the ACL change\'s commit timestamp). The real bug would be the <i>new-enemy</i> problem: Alice removes Bob, then adds a secret paragraph; if a stale ACL check let Bob in, he sees it. Zookies (S3) or Spanner commit timestamps (S5) make "check at least as fresh as the content" enforceable.</p>')}
    ${c.details('Someone\'s bug wrote garbage ops into a doc at rev 5,000–5,200. Restore it.', '<p>Never rewrite history in place. Rebuild the model at rev 4,999 (snapshot + replay), compute the inverse of ops 5,000–5,200 (or a diff to the good state), and <b>commit it as a new op</b> at head — clients receive it like any other edit, version history shows "Restored version", and the bad ops stay for forensics. This is why the op log is immutable and why "Restore this version" in Docs is just a new revision.</p>')}
    ${c.details('Why not make Kafka the source of truth for ops (event sourcing all the way)?', '<p>Kafka gives ordering per partition, but not <b>per-doc compare-and-set</b>: you can\'t say "append only if the last offset for this doc is 1042 and my epoch is 42". Fencing needs a conditional write. Kafka is also bad at "give me ops 1043+ for this one doc" (you\'d scan a partition shared by thousands of docs). Use it as the change stream <i>from</i> the op log, not as the op log.</p>')}
    ${c.details('Why GC with <code>maxversions=1</code> and explicit deletes instead of a <code>maxage</code> policy?', '<p>We use the cell timestamp as the <b>owner epoch</b>, not wall time, so an age-based GC would compare "now" to an epoch number and delete live data. Retention is enforced by the compaction job after it has written the history chunk to GCS and committed the <code>history_chunks</code> row — delete only what is provably archived.</p>')}
  `;

  const QUIZ = [
    { q: 'At S0, Alice and Bob each autosave the whole document from their tab. Bob\'s tab loaded version 3; the row is now at version 4. With no version check, what happens?', options: ['The DB merges both edits', 'Bob\'s save silently overwrites Alice\'s edit (lost update)', 'Postgres raises a serialization error', 'The save is rejected with 409'], answer: 1, explain: 'Plain UPDATE is last-writer-wins. An optimistic version check would turn it into a 409 — still not collaboration.' },
    { q: 'Why is the op-log primary key <code>(doc_id, rev)</code> and not a global BIGSERIAL id?', options: ['BIGSERIAL is slower to generate', 'Open-doc reads a contiguous range per doc and the PK enforces one op per rev', 'Postgres can\'t index UUIDs', 'It saves disk space'], answer: 1, explain: 'The access pattern is "ops of doc X after rev N"; the composite PK makes it one index range scan and also forbids two ops at the same rev.' },
    { q: 'At S2 a zombie owner (epoch 41) tries to commit after a new owner took epoch 42. What stops it?', options: ['The Redis lease TTL', '<code>UPDATE documents … WHERE head_rev = $n AND owner_epoch = 41</code> matches 0 rows and the txn rolls back', 'The unique index on client_seq', 'Read replicas reject it'], answer: 1, explain: 'The lease only says who should own it; the fencing token checked inside the write is what actually stops a stale writer.' },
    { q: 'Which Bigtable row key for the op log causes a write hotspot?', options: ['<code>{doc_id UUIDv4}#{rev:020}</code>', '<code>{hash(seq)%64}#{seq}#{rev:020}</code>', '<code>{timestamp_ms}#{doc_id}</code>', 'All of them evenly'], answer: 2, explain: 'Monotonic leading components send every new write to the last tablet; splitting does not help.' },
    { q: 'Why is <code>rev</code> zero-padded to 20 digits in the row key?', options: ['To make keys look uniform', 'Bigtable sorts keys as bytes; without padding "10" sorts before "9"', 'Bigtable requires fixed-width keys', 'For compression'], answer: 1, explain: 'Lexicographic byte order must match numeric order so a prefix scan returns ops in rev order.' },
    { q: '"Shared with me" at S3 without the <code>user_docs</code> table means…', options: ['One query on the user\'s shard', 'A scatter-gather over all 64 doc shards, latency = slowest shard', 'A query to Elasticsearch only', 'It cannot be answered'], answer: 1, explain: 'doc_acl is sharded by doc_id; asking "all docs for user X" must hit every shard. The reverse index keyed by user_id makes it single-shard.' },
    { q: 'What does INTERLEAVE IN PARENT Documents buy you at S5 in Spanner?', options: ['Global secondary indexes for free', 'Child rows (comments, snapshots) are stored physically with their doc row → one split, local transactions', 'Faster DDL', 'Multi-region writes without Paxos'], answer: 1, explain: 'Interleaving co-locates a doc with its children, so "doc + comments" reads and writes stay within one split.' },
    { q: 'Why does the S5 design keep the op log in a <b>regional</b> Bigtable instead of multi-region Spanner?', options: ['Spanner can\'t store blobs', 'A cross-region commit (~60–100 ms) per op is too slow for typing; ops only need the doc\'s home region', 'Bigtable is cheaper per GB, nothing else', 'Spanner has no range scans'], answer: 1, explain: 'Metadata/ACL needs global consistency; per-keystroke ops need low latency in the home region, with async (or opt-in sync) replication to a paired region.' },
    { q: 'At S2 the <code>documents</code> table grows 20× while row count is unchanged. Most likely cause?', options: ['TOAST compression is off', 'Dead tuples from 30 K head_rev UPDATEs/s that autovacuum can\'t clean, often because a long query pins xmin', 'Too many indexes', 'WAL archiving failed'], answer: 1, explain: 'MVCC writes a new tuple per UPDATE. Fix: HOT updates (fillfactor), aggressive autovacuum, no long-running replica queries with hot_standby_feedback, fewer updates.' },
    { q: 'Correct order for an online store migration?', options: ['Cut over → backfill → dual-write', 'Expand → dual-write → backfill → shadow-read/verify → cut over → contract', 'Backfill → cut over → dual-write', 'Stop writes → copy → start writes'], answer: 1, explain: 'Dual-write first so nothing written during the backfill is missed; verify before you flip; contract only after clean days.' },
    { q: 'An async replica is promoted after the primary dies; clients reconnect with <code>last_rev</code> 1050 but head is 1043. What went wrong?', options: ['Clock skew', 'Ops were acked before being replicated, so the acked tail was lost', 'The client double-counted revs', 'The CAS failed'], answer: 1, explain: 'If you ack before replication, your RPO is your replication lag. Ack after a quorum/sync-standby write.' },
    { q: 'A 2-second-stale "Shared with me" list is acceptable because…', options: ['Users never notice', 'The open path does its own strongly consistent ACL check, so a stale list can never grant access', 'Kafka guarantees exactly-once', 'user_docs is the ACL authority'], answer: 1, explain: 'Derived lists are for display; authority lives in the tuples, checked with a zookie on open.' },
  ];

  const TAKEAWAYS = [
    'Store <b>what happened</b> (an append-only op log keyed <code>(doc_id, rev)</code>) plus periodic snapshots — not the document content.',
    'Each data <b>shape</b> gets its own store when the numbers demand it: ops → wide-column log; snapshots → object storage; metadata/ACL → (sharded) SQL; per-user lists → a reverse index keyed by <code>user_id</code>.',
    'Gap-free revs and safe ownership hand-offs come from <b>one writer + a conditional write with an epoch</b> — in SQL a guarded UPDATE, in Bigtable CheckAndMutate on a head row, in Cassandra an LWT.',
    'Row keys decide both <b>load distribution</b> and <b>scan shape</b>: lead with a high-cardinality, non-monotonic id; zero-pad numbers.',
    'Any query keyed by something other than the shard key becomes scatter-gather — build a derived index (user_docs, ES) fed by a change stream, and never use it for authorization.',
    'Tier the op log: hot ops for N days, compacted history chunks in object storage; snapshot frequency trades open latency against write bandwidth.',
    'Durability is defined at the ack: ack only after a replicated write. Async cross-region replication means a non-zero RPO — offer RPO-0 per doc at a latency cost.',
    'Every stage change is an online migration: expand → dual-write → backfill → shadow-read → cut over at an epoch boundary → contract. Guard every DDL with lock_timeout and CONCURRENTLY.',
  ];

  /* ================================================================== */
  /* Wiring                                                              */
  /* ================================================================== */
  const setStat = (root, id, v, tone) => {
    const el = root.querySelector('#' + id);
    if (!el) return;
    el.querySelector('.stat-value').textContent = v;
    if (tone !== undefined) el.className = 'stat' + (tone ? ' stat-' + tone : '');
  };

  function clientsHTML(s) {
    const card = (uid, txt, cls, sub) => `<div class="dx-client"><div class="who" style="color:${U[uid].col}">${U[uid].n} <span class="dim">${esc(sub)}</span></div><div class="txt ${cls}">${esc(txt)}</div></div>`;
    if (s.stage === 0) {
      const S0 = s.s0;
      const tab = (uid, cl) => card(uid, cl.text, cl.text !== S0.content ? 'stale' : '', `tab copy · v${cl.v}${cl.text !== S0.content ? ' · differs from DB' : ''}`);
      return tab(42, S0.alice) + tab(77, S0.bob) + card(105, 'no sharing in S0 — owner only', 'none', 'no access') +
        `<div class="small muted" style="grid-column:1/-1">DB row <code>documents.content</code> = <code>${esc(S0.content)}</code> · version ${S0.version}</div>`;
    }
    const role = roleOf(s, 105);
    const opened = s.recent[105] != null;
    return card(42, s.text, '', `owner · at rev ${s.head}`) + card(77, s.text, '', `editor · at rev ${s.head}`) +
      card(105, role ? (opened ? s.text : 'shared, not opened yet') : '403 — not shared', role && opened ? '' : 'none', role ? `${role}${opened ? ' · rev ' + s.head : ''}` : 'no access');
  }

  function wireExplorer(root, ctx) {
    const $ = (id) => root.querySelector('#' + id);
    let s, groups, n;
    const LABEL = { alice: '⌨️ Alice types', bob: '✂️ Bob deletes a word', open: '📂 Carol opens', share: '🔗 Share with Carol', comment: '💬 Carol comments', snap: '📸 Snapshot', retry: '🔁 Retry last op', zombie: '🧟 Stale owner writes' };
    let playing = 0;
    const draw = () => {
      $('dx-stores').innerHTML = renderViewsHTML(s);
      $('dx-clients').innerHTML = clientsHTML(s);
      $('dx-banner').innerHTML = s.banner ? `<div class="dx-banner ${s.banner.tone}">${s.banner.html}</div>` : '';
      $('dx-log').innerHTML = groups.length
        ? groups.slice().reverse().map((g) => `<div class="dx-sep">${esc(g.label)}</div>` + renderLogHTML(g.entries)).join('')
        : '<div class="dim small" style="padding:6px">Press an action — the statements appear here.</div>';
      $('dx-erd').innerHTML = erdSVG(s.stage);
      const fresh = Object.keys(s.fresh);
      const boxes = [...$('dx-erd').querySelectorAll('[data-v]')];
      boxes.forEach((b) => { if (fresh.includes(b.getAttribute('data-v'))) b.classList.add('hot'); });
      ctx.timeout(() => boxes.forEach((b) => b.classList.remove('hot')), 1800);
    };
    const flushNow = () => {
      if (!s.pending.length) return false;
      const a = s.log.length;
      s.fresh = {};
      flushPending(s);
      const g = groups[groups.length - 1];
      if (g) g.entries.push(...s.log.slice(a).map((e) => Object.assign({}, e, { kind: e.kind === 'r' ? 'r' : e.kind === 'x' ? 'x' : 'a' })));
      return true;
    };
    const run = (act) => {
      flushNow();
      const a = s.log.length;
      exec(s, act);
      n++;
      const lab = s.stage === 0 && act === 'open' ? '📂 Bob reloads' : LABEL[act];
      groups.push({ label: `#${n} ${lab} · ${STAGES[s.stage].k}`, entries: s.log.slice(a) });
      if (groups.length > 30) groups.shift();
      draw();
      if (s.pending.length) {
        const mine = s;
        ctx.timeout(() => {
          if (ctx.dead || mine !== s) return;
          if (flushNow()) draw();
        }, 1200);
      }
    };
    const setStage = (i) => {
      playing++;
      s = freshState(i);
      s.s0.check = $('dx-vcheck').checked;
      groups = [];
      n = 0;
      STAGES.forEach((_, j) => $('dx-s' + j).classList.toggle('on', j === i));
      $('dx-sname').textContent = `${STAGES[i].k} · ${STAGES[i].name} · ${STAGES[i].docs} docs · ${STAGES[i].w}`;
      $('dx-vwrap').style.display = i === 0 ? '' : 'none';
      $('dx-open').textContent = i === 0 ? '📂 Bob reloads' : '📂 Carol opens doc';
      draw();
    };
    STAGES.forEach((_, i) => $('dx-s' + i).addEventListener('click', () => setStage(i)));
    $('dx-vcheck').addEventListener('change', () => { if (s) s.s0.check = $('dx-vcheck').checked; });
    ['alice', 'bob', 'open', 'share', 'comment', 'snap', 'retry', 'zombie'].forEach((a) => $('dx-' + a).addEventListener('click', () => { playing++; run(a); }));
    $('dx-reset').addEventListener('click', () => setStage(s.stage));
    $('dx-play').addEventListener('click', () => {
      setStage(s.stage);
      const token = playing;
      const script = s.stage === 0 ? ['alice', 'bob', 'open', 'alice'] : SCRIPT.concat(['zombie']);
      script.forEach((a, k) => ctx.timeout(() => { if (!ctx.dead && token === playing) run(a); }, 300 + k * 1400));
    });
    setStage(2);
  }

  /* ---------- Lab 2: query planner ---------- */
  const LANES = [
    [['pg', 'Postgres (app VM)', 1]],
    [['pg', 'Postgres', 1]],
    [['redis', 'Redis', 1], ['pgp', 'PG primary', 1], ['part', 'doc_operations partitions', 16], ['pgr', 'PG read replicas', 2], ['gcs', 'GCS (blobs)', 1]],
    [['redis', 'Redis (leases)', 1], ['authz', 'authz service', 4], ['sql', 'SQL shards (doc_id)', 64], ['ud', 'user_docs shards (user_id)', 16], ['bt', 'Bigtable tablet servers', 48], ['gcs', 'GCS', 1], ['es', 'Elasticsearch shards', 32]],
    [['cache', 'cluster caches', 1], ['route', 'doc_routes', 1], ['authz', 'authz service', 8], ['sql', 'SQL shards (doc_id)', 256], ['ud', 'user_docs shards', 64], ['bt', 'Bigtable (hot tier)', 96], ['gcs', 'GCS (snapshots + history)', 1], ['es', 'Elasticsearch shards', 64]],
    [['edge', 'edge / cell router', 1], ['sp', 'Spanner splits', 128], ['bt', 'Bigtable eu-west1 (home)', 96], ['bt2', 'Bigtable eu-north1 (pair)', 1], ['gcs', 'GCS dual-region', 1], ['es', 'Elasticsearch (regional)', 64]],
  ];
  // step: [lane, cells('one'|'all'|n), median ms, rows, index/plan text, query text, {hit, hitMs}]
  const P = (lane, cells, med, rows, idx, txt, x) => Object.assign({ lane, cells, med, rows, idx, txt, sig: 0.45 }, x || {});
  function plan(q, st, o) {
    const I = o.idx, C = o.cache;
    const NA = (why) => ({ na: why, phases: [] });
    const ph = [];
    if (q === 'open') {
      if (st === 0) ph.push([P('pg', 'one', 1.2, 1, 'documents_pkey', 'SELECT title, content, version FROM documents WHERE id = 1001')]);
      else if (st === 1) {
        ph.push([P('pg', 'one', 0.4, 1, 'doc_acl_pkey', "SELECT role FROM doc_acl WHERE doc_id = $1 AND principal_id = '105'")]);
        ph.push([P('pg', 'one', 2.5, 251, 'doc_snapshots_pkey + doc_operations_pkey (range)', 'latest snapshot ≤ head; ops WHERE doc_id = $1 AND rev > snap_rev ORDER BY rev')]);
      } else if (st === 2) {
        ph.push([P('redis', 'one', 0.3, 1, 'GET', 'GET doc:owner:{doc} → collab-3 (route the socket)'), P('pgr', 1, 0.6, 1, 'doc_acl_pkey', 'ACL check on a replica')]);
        ph.push([P('pgr', 1, 3, 251, 'pkey range on 1 partition', 'snapshot + tail ops (only if the owner doesn\'t have it in memory)', { hit: C ? 0.7 : 0, hitMs: 0.2 }), P('part', 'one', 0, 0, 'partition pruning: hash(doc_id) % 16', '')]);
      } else if (st === 3) {
        ph.push([P('authz', 'one', 2.5, 3, 'tuples by (object, relation)', 'Check(doc:7f3a#viewer@user:105, zookie)', { hit: C ? 0.85 : 0, hitMs: 0.15 }), P('redis', 'one', 0.3, 1, 'GET', 'owner lease'), P('sql', 'one', 1.2, 1, 'documents_pkey', 'SELECT title, snapshot_rev … WHERE id = $1')]);
        ph.push([P('gcs', 'one', 18, 1, 'object key', 'GET snapshots/{doc}/{rev}.pb.zst (~40 KB)', { hit: C ? 0.6 : 0, hitMs: 0.2 }), P('bt', 'one', 4, 250, 'row range', 'ReadRows [{doc}#{snap+1:020}, {doc}#head]')]);
      } else if (st === 4) {
        ph.push([P('cache', 'one', 0.3, 1, 'acl:{doc}:{user}', 'ACL-check cache', { miss: C ? 0.05 : 1, missMs: 3, missLane: 'authz' }), P('route', 'one', 1.5, 1, 'doc_routes PK', 'which session server owns the doc?')]);
        ph.push([P('cache', 'one', 0.4, 1, 'snap:{doc}', 'snapshot cache (10 min)', { miss: C ? 0.2 : 1, missMs: 18, missLane: 'gcs' }), P('bt', 'one', 3.5, 120, 'row range', 'ReadRows tail since snapshot (snapshot every 250 ops)')]);
      } else {
        ph.push([P('edge', 'one', 0.6, 1, 'DocRoutes (stale read, 10 s)', 'route to home region + cell'), P('sp', 'one', 2.5, 4, 'RelationTuples PK', 'Check at a fresh-enough timestamp (bounded staleness)', { hit: C ? 0.85 : 0, hitMs: 0.15 })]);
        ph.push([P('gcs', 'one', 16, 1, 'object key', 'snapshot (dual-region bucket)', { hit: C ? 0.75 : 0, hitMs: 0.2 }), P('bt', 'one', 3.5, 120, 'row range', 'tail ops in home region')]);
      }
    } else if (q === 'commit') {
      if (st === 0) ph.push([P('pg', 'one', 3, 1, 'documents_pkey', 'UPDATE documents SET content = <30 KB>, version = version + 1 WHERE id = 1001 AND version = $v')]);
      else if (st === 1) ph.push([P('pg', 'one', 1.4, 2, 'PK insert + PK update, 1 fsync', 'BEGIN; INSERT INTO doc_operations …; UPDATE documents SET head_rev = n WHERE head_rev = n-1; COMMIT')]);
      else if (st === 2) {
        ph.push([P('pgp', 'one', o.region === 'rpo0' ? 2.6 : 1.8, 2, 'PK insert into 1 partition + guarded UPDATE', 'INSERT op; UPDATE documents … AND owner_epoch = 42 (synchronous_commit = remote_write → ANY 1 standby)'), P('part', 'one', 0, 0, 'partition pruning', '')]);
      } else if (st <= 4) {
        ph.push([P('bt', 'one', 3, 1, 'row key {doc}#{rev:020}', 'MutateRow op (cell ts = epoch)')]);
        ph.push([P('bt', 'one', 3.5, 1, 'row key {doc}#head', 'CheckAndMutateRow head: e=42|rev=n-1 → n  (ack only if matched)')]);
      } else {
        ph.push([P('bt', 'one', 3, 1, 'row key {doc}#{rev:020}', 'MutateRow op — 3-zone quorum in europe-west1')]);
        ph.push([P('bt', 'one', 3.5, 1, '{doc}#head', 'CheckAndMutateRow head')].concat(o.region === 'rpo0' ? [P('bt2', 'one', 80, 1, 'sync replicate', 'RPO-0 doc: wait for europe-north1 ack', { sig: 0.2 })] : []));
      }
    } else if (q === 'recent' || q === 'shared') {
      const isS = q === 'shared';
      if (st === 0) {
        if (isS) return NA('S0 has no sharing — only owner_id.');
        ph.push([I ? P('pg', 'one', 0.6, 20, 'documents_owner_updated_idx', 'SELECT id, title FROM documents WHERE owner_id = 42 ORDER BY updated_at DESC LIMIT 20')
          : P('pg', 'one', 4, 1000, 'Seq Scan on documents (1 K rows)', 'same query, no index — fine at 1 K docs')]);
      } else if (st <= 2) {
        const lane = st === 2 ? 'pgr' : 'pg';
        const rows = st === 2 ? 4e7 : 2e5;
        ph.push([I ? P(lane, st === 2 ? 1 : 'one', 1.5, 50, isS ? 'doc_acl_by_principal (principal_id, doc_id)' : 'user_recent_docs_pkey (user_id, last_opened_at DESC)', isS ? "SELECT d.id, d.title FROM doc_acl a JOIN documents d ON d.id = a.doc_id WHERE a.principal_id = '105' LIMIT 50" : 'SELECT … FROM user_recent_docs WHERE user_id = 105 ORDER BY last_opened_at DESC LIMIT 50')
          : P(lane, st === 2 ? 1 : 'one', st === 2 ? 2400 : 25, rows, 'Seq Scan on ' + (isS ? 'doc_acl' : 'documents ⋈ doc_acl') + ' (' + sim.fmt(rows) + ' rows)', 'same query without the by-user index', { sig: 0.25 })]);
      } else if (st <= 4) {
        const n = st === 3 ? 64 : 256;
        if (I) ph.push([P('ud', 'one', 2, 50, isS ? 'user_docs PK (user_id, role, doc_id)' : 'user_docs (user_id, last_opened_at DESC)', `SELECT doc_id, title, role FROM user_docs WHERE user_id = 105 ${isS ? "AND role <> 'owner'" : 'ORDER BY last_opened_at DESC'} LIMIT 50`)]);
        else ph.push([P('sql', 'all', 2.2, n * 3, 'doc_acl_by_principal on EVERY shard', `scatter: SELECT doc_id FROM doc_acl WHERE principal_id = '105' — on all ${n} shards, merge, sort`, { sig: 0.55 })]);
      } else {
        if (I) ph.push([P('sp', 'one', 3, 50, 'UserDocs PK (UserId, DocId) — 1 split', 'SELECT DocId, Title, Role FROM UserDocs WHERE UserId = 105 (stale read 10 s)')]);
        else ph.push([P('sp', 'all', 3, 384, 'RelationTuples_BySubject global index (all splits)', 'SELECT ObjectId FROM RelationTuples@{FORCE_INDEX=…} WHERE Subject = \'user:105\' — index not co-located', { sig: 0.5 })]);
      }
    } else if (q === 'check') {
      if (st === 0) ph.push([P('pg', 'one', 0.4, 1, 'documents_pkey', 'SELECT owner_id = $me FROM documents WHERE id = 1001')]);
      else if (st <= 2) ph.push([P(st === 2 ? 'pgr' : 'pg', st === 2 ? 1 : 'one', 0.4, 1, 'doc_acl_pkey (doc_id, principal_type, principal_id)', "SELECT role FROM doc_acl WHERE doc_id = $1 AND principal_id IN ('105', 'group:eng', 'domain:acme.com')")]);
      else if (st === 3) ph.push([P('authz', 'one', 2.5, 3, 'tuples (object, relation) + userset rewrite', 'Check(doc#viewer@user:105) — follows parent folder', { hit: C ? 0.85 : 0, hitMs: 0.15 })]);
      else if (st === 4) ph.push([P('cache', 'one', 0.3, 1, 'acl:{doc}:{user}', 'ACL cache (60 s, invalidated by acl-changes)', { miss: C ? 0.05 : 1, missMs: 3, missLane: 'authz' })]);
      else ph.push([P('sp', 'one', 2, 3, 'RelationTuples PK', 'read at max(zookie, now-10 s) — local replica', { hit: C ? 0.85 : 0, hitMs: 0.15 })]);
    } else if (q === 'history') {
      if (st === 0) return NA('S0 keeps only the latest content — there is no history to load.');
      if (st <= 2) ph.push([P(st === 2 ? 'pgr' : 'pg', st === 2 ? 1 : 'one', 35, 5000, 'doc_operations_pkey range', 'SELECT rev, author_id, created_at FROM doc_operations WHERE doc_id = $1 AND rev > $from ORDER BY rev LIMIT 5000 → group by author × 5 min in the app', { sig: 0.35 })].concat(st === 2 ? [P('part', 'one', 0, 0, 'pruned to 1 partition', '')] : []));
      else if (st === 3) ph.push([P('bt', 'one', 25, 5000, 'row range', 'ReadRows {doc}#… 5,000 ops'), P('sql', 'one', 1.5, 10, 'snapshots_pkey', 'snapshot pointers for the version list')]);
      else ph.push([P(st === 5 ? 'sp' : 'sql', 'one', 1.5, 40, st === 5 ? 'HistoryChunks ↳ Documents' : 'history_chunks_pkey', 'SELECT from_rev, to_rev, object_key, authors FROM history_chunks WHERE doc_id = $1')], [P('gcs', 'one', 30, 3, 'object keys', 'GET 3 chunks ({doc}/{from}-{to}.ops.zst) — compacted, author × 5-min groups'), P('bt', 'one', 4, 300, 'row range', 'recent hot ops')]);
    } else if (q === 'comment') {
      if (st <= 1) return NA('No comments table until S2.');
      if (st === 2) ph.push([P('pgr', 1, 0.5, 1, 'doc_acl_pkey', 'role ≥ commenter?')], [P('pgp', 'one', 2, 2, 'comments_pkey + outbox', 'INSERT INTO comments …; INSERT INTO notifications_outbox …')]);
      else if (st === 3) ph.push([P('authz', 'one', 2.5, 3, 'tuples', 'Check(doc#commenter@user:105)', { hit: C ? 0.85 : 0, hitMs: 0.15 })], [P('sql', 'one', 2.5, 2, 'comments_pkey + outbox', 'BEGIN; INSERT comments; INSERT outbox(comment-events); COMMIT')]);
      else if (st === 4) ph.push([P('cache', 'one', 0.3, 1, 'acl cache', 'role ≥ commenter?', { miss: C ? 0.05 : 1, missMs: 3, missLane: 'authz' })], [P('sql', 'one', 2.5, 2, 'comments_pkey + outbox', 'one shard txn')]);
      else ph.push([P('sp', 'one', 2, 3, 'RelationTuples', 'check commenter')], [P('sp', 'one', o.region === 'far' ? 10 : 12, 1, 'Comments ↳ INTERLEAVE IN Documents (same split)', 'INSERT Comments — multi-region EU config: Paxos across 3 EU regions', { sig: 0.3 })]);
    } else if (q === 'search') {
      if (st <= 2) {
        const lane = st === 2 ? 'pgr' : 'pg';
        const rows = [1e3, 1e5, 2e7][st];
        ph.push([I ? P(lane, st === 2 ? 1 : 'one', st === 2 ? 60 : 8, 200, 'GIN (to_tsvector(content)) / pg_trgm', "SELECT … WHERE tsv @@ plainto_tsquery('launch') AND id IN (docs I can see)", { sig: 0.5 })
          : P(lane, st === 2 ? 1 : 'one', [3, 300, 25000][st], rows, `Seq Scan, ILIKE '%launch%' over ${sim.fmt(rows)} docs`, "SELECT … WHERE content ILIKE '%launch%'", { sig: 0.2 })]);
      } else {
        const n = st === 3 ? 32 : 64;
        ph.push([P('es', 'all', 9, n * 10, 'inverted index on every shard; filter acl_principals ∈ {user:105, group:…}', 'query_then_fetch: match body:"launch" + terms filter → top 10 per shard, merge', { sig: 0.5 })]);
        if (st === 5) ph[0][0].txt += ' (regional index only)';
      }
    }
    return { phases: ph };
  }

  function wirePlanner(root, ctx) {
    const $ = (id) => root.querySelector('#' + id);
    const randn = (r) => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
    const run = () => {
      const q = $('qp-q').value, st = +$('qp-stage').value;
      const o = { idx: $('qp-idx').checked, cache: $('qp-cache').checked, region: $('qp-region').value };
      const lanes = LANES[st];
      const p = plan(q, st, o);
      const touched = {};
      let fan = 0, rows = 0;
      const mark = (lane, cells, cls) => {
        const L = lanes.find((x) => x[0] === lane);
        if (!L) return 0;
        const n = L[2];
        const t = (touched[lane] = touched[lane] || {});
        const start = sim.fnv1a(DOC + lane) % n;
        const k = cells === 'all' ? n : cells === 'one' ? 1 : Math.min(n, cells);
        for (let j = 0; j < k; j++) t[(start + j) % n] = cls || 'on';
        return k;
      };
      p.phases.forEach((phase) => phase.forEach((sp) => {
        if (sp.med === 0) { mark(sp.lane, sp.cells); return; }
        if (sp.missLane) {
          fan += mark(sp.lane, sp.cells, 'cache');
          if (sp.miss > 0.5) fan += mark(sp.missLane, 'one');
          else mark(sp.missLane, 'one', 'cache');
        } else fan += mark(sp.lane, sp.cells, sp.hit > 0.5 ? 'cache' : 'on');
        rows += sp.rows;
      }));
      $('qp-lanes').innerHTML = lanes.map(([id, name, n]) => {
        const t = touched[id] || {};
        const cells = n === 1 ? `<div class="qp-cell big ${t[0] || ''}">${t[0] ? (t[0] === 'cache' ? 'cache' : 'hit') : 'idle'}</div>`
          : Array.from({ length: n }, (_, j) => `<div class="qp-cell ${t[j] || ''}" title="${esc(name)} #${j}"></div>`).join('');
        return `<div class="qp-lane"><div class="qp-lname">${esc(name)}${n > 1 ? ' ×' + n : ''}</div><div class="qp-cells">${cells}</div></div>`;
      }).join('');
      if (p.na) {
        $('qp-plan').innerHTML = `<span class="ph">N/A</span> ${esc(p.na)}`;
        ['qp-fan', 'qp-rt', 'qp-p50', 'qp-p99', 'qp-rows'].forEach((id) => setStat(root, id, '–', ''));
        sim.barChart($('qp-hist'), { labels: [], values: [] });
        return;
      }
      const lines = p.phases.map((phase, k) => `<span class="ph">round trip ${k + 1}${phase.length > 1 ? ' (parallel)' : ''}</span>\n` + phase.filter((x) => x.txt).map((x) => {
        const L = lanes.find((y) => y[0] === x.lane);
        const where = x.cells === 'all' ? `ALL ${L[2]} × ${L[1]}  ← scatter-gather` : `1 × ${L[1]}`;
        const c2 = x.missLane ? ` · cache hit ${(100 - (x.miss || 0) * 100).toFixed(0)}%` : x.hit ? ` · cache hit ${(x.hit * 100).toFixed(0)}%` : '';
        return esc(`  → ${where}${c2}\n    ${x.txt}\n    index: ${x.idx}`);
      }).join('\n')).join('\n');
      const farNote = o.region === 'far' ? (st < 5 ? '\n<span class="ph">+ client on another continent:</span> +85 ms RTT to the single region' : '\n<span class="ph">+ client far away (S5):</span> the edge terminates TLS nearby, but the doc lives in its home region → +85 ms per round trip to it') : '';
      $('qp-plan').innerHTML = lines + farNote;
      // simulate
      const r = sim.rng(7 + st * 13 + q.length);
      const N = 2000, lat = new Float64Array(N);
      const extra = o.region === 'far' ? 85 : 0;
      for (let i = 0; i < N; i++) {
        let tot = extra;
        p.phases.forEach((phase) => {
          let pm = 0;
          phase.forEach((sp) => {
            if (!sp.med) return;
            const L = lanes.find((y) => y[0] === sp.lane);
            const k = sp.cells === 'all' ? L[2] : 1;
            let m = 0;
            for (let j = 0; j < k; j++) {
              let base = sp.med;
              if (sp.hit && r() < sp.hit) base = sp.hitMs;
              let v = base * Math.exp(sp.sig * randn(r));
              if (r() < 0.005) v += base * 8 + 15; // GC pause / compaction stall tail
              if (sp.missLane) v = (r() < sp.miss ? sp.missMs * Math.exp(0.45 * randn(r)) : v);
              if (v > m) m = v;
            }
            if (k > 1) m += k * 0.06; // coordinator: fan-out, merge, sort
            if (m > pm) pm = m;
          });
          tot += pm;
        });
        lat[i] = tot + 0.3;
      }
      const sorted = Array.from(lat).sort((a, b) => a - b);
      const p50 = sorted[N >> 1], p99 = sorted[Math.floor(N * 0.99)];
      setStat(root, 'qp-fan', String(fan), fan > 20 ? 'bad' : fan > 3 ? 'warn' : 'good');
      setStat(root, 'qp-rt', String(p.phases.length));
      setStat(root, 'qp-p50', sim.fmtMs(p50), p50 > 100 ? 'bad' : p50 > 10 ? 'warn' : 'good');
      setStat(root, 'qp-p99', sim.fmtMs(p99), p99 > 200 ? 'bad' : p99 > 25 ? 'warn' : 'good');
      setStat(root, 'qp-rows', sim.fmt(rows));
      const lo = Math.log10(Math.max(0.1, sorted[0])), hi = Math.log10(sorted[N - 1] * 1.01);
      const B = 24, counts = new Array(B).fill(0), labels = [];
      for (let b = 0; b < B; b++) labels.push(b % 4 === 0 ? sim.fmtMs(Math.pow(10, lo + ((hi - lo) * b) / B)) : '');
      sorted.forEach((v) => counts[Math.min(B - 1, Math.floor(((Math.log10(v) - lo) / (hi - lo || 1)) * B))]++);
      const p99b = Math.floor(((Math.log10(p99) - lo) / (hi - lo || 1)) * B);
      sim.barChart($('qp-hist'), { labels, values: counts, colors: counts.map((_, b) => (b >= p99b ? '#ef4444' : b >= B / 2 ? '#f97316' : '#3b82f6')), fmt: (v) => sim.fmt(Math.round(v)) });
    };
    ['qp-q', 'qp-stage', 'qp-idx', 'qp-cache', 'qp-region'].forEach((id) => $(id).addEventListener('change', run));
    $('qp-run').addEventListener('click', run);
    run();
  }

  /* ---------- Lab 3: op-log growth & compaction ---------- */
  function wireCalc(root, ctx) {
    const $ = (id) => root.querySelector('#' + id);
    const LO = Math.log10(100), HI = Math.log10(2e7);
    const toPeak = (v) => Math.pow(10, LO + ((HI - LO) * v) / 100);
    const fromPeak = (p) => Math.round(((Math.log10(p) - LO) / (HI - LO)) * 100);
    const PRESET = { 1: [1e3, 3], 2: [3e4, 3], 3: [4e5, 3], 4: [4e6, 3], 5: [1.5e7, 3] };
    const B = sim.fmtBytes;
    const dec = (b) => { // decimal units so numbers match DESIGN.md
      const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB']; let i = 0;
      while (b >= 1000 && i < u.length - 1) { b /= 1000; i++; }
      return (i ? b.toFixed(b < 10 ? 2 : b < 100 ? 1 : 0) : Math.round(b)) + ' ' + u[i];
    };
    void B;
    const calc = () => {
      const peak = toPeak(+$('oc-peak').value), ratio = +$('oc-ratio').value / 100, bytes = +$('oc-bytes').value;
      const ret = +$('oc-ret').value, comp = +$('oc-comp').value / 100, N = +$('oc-snap').value, rf = +$('oc-rf').value;
      $('oc-peak-v').textContent = sim.fmt(peak) + '/s';
      $('oc-ratio-v').textContent = Math.round(ratio * 100) + '%';
      $('oc-bytes-v').textContent = bytes + ' B';
      $('oc-ret-v').textContent = ret + ' d';
      $('oc-comp-v').textContent = Math.round(comp * 100) + '%';
      $('oc-snap-v').textContent = N;
      $('oc-rf-v').textContent = '×' + rf;
      const ops = peak * ratio * 86400, raw = ops * bytes;
      const hot = raw * ret * rf, coldYr = raw * comp * Math.max(0, 365 - ret), untier = raw * 365 * rf;
      const snaps = ops / N, snapB = snaps * 40960;
      const tail = N / 2, openB = 40960 + tail * bytes, openMs = 20 + tail * 0.005;
      setStat(root, 'oc-ops', sim.fmt(ops));
      setStat(root, 'oc-raw', dec(raw));
      setStat(root, 'oc-hot', dec(hot), hot > 1e15 ? 'bad' : hot > 1e14 ? 'warn' : '');
      setStat(root, 'oc-cold', dec(coldYr));
      setStat(root, 'oc-untier', dec(untier), untier > 1e15 ? 'bad' : '');
      setStat(root, 'oc-snaps', sim.fmt(snaps));
      setStat(root, 'oc-snapb', dec(snapB), snapB > raw * 2 ? 'warn' : '');
      setStat(root, 'oc-tail', Math.round(tail) + ' ops', tail > 1000 ? 'warn' : 'good');
      setStat(root, 'oc-openb', dec(openB));
      setStat(root, 'oc-openms', sim.fmtMs(openMs), openMs > 50 ? 'warn' : 'good');
      const days = 365, untierS = [], tierS = [];
      for (let d = 0; d <= days; d += 5) {
        untierS.push(raw * d * rf / 1e12);
        tierS.push((raw * Math.min(d, ret) * rf + raw * comp * Math.max(0, d - ret)) / 1e12);
      }
      sim.lineChart($('oc-chart'), { series: [{ name: 'untiered (all ops hot × RF)', color: '#ef4444', data: untierS }, { name: `tiered (${ret} d hot + ${Math.round(comp * 100)}% cold)`, color: '#22c55e', data: tierS }], yLabel: 'TB stored', xLabel: 'days →', fmtY: (v) => sim.fmt(v) + ' TB' });
      const Ns = [], openK = [], snapK = [];
      for (let n = 50; n <= 5000; n += 50) { Ns.push(n); openK.push((40960 + (n / 2) * bytes) / 1024); snapK.push((40960 / n) * 1000 / 1024); }
      sim.lineChart($('oc-chart2'), { series: [{ name: 'KB read per open', color: '#3b82f6', data: openK }, { name: 'snapshot KB written per 1 K ops', color: '#f97316', data: snapK }], yLabel: 'KB', xLabel: 'snapshot every N ops (50 → 5000) →', fmtY: (v) => sim.fmt(v) });
      const save = untier ? 1 - (raw * ret * rf + coldYr) / untier : 0;
      $('oc-note').innerHTML = `Tiering saves <b>${Math.round(save * 100)}%</b> of op-log storage after a year (${dec(untier)} → ${dec(raw * ret * rf + coldYr)}). ` +
        `Snapshotting every <b>${N}</b> ops writes ${(40960 / N / bytes).toFixed(1)}× the op bytes again as snapshots; an open replays ~${Math.round(tail)} ops. ` +
        (N < 200 ? 'Snapshots now cost more write bandwidth than the ops themselves — raise N.' : N > 2000 ? 'Opens replay thousands of ops — p99 open latency suffers on busy docs; lower N or snapshot by bytes/time too.' : 'This is the sweet spot most systems pick (a few hundred ops, or every ~30 s of activity).');
    };
    $('oc-stage').addEventListener('change', () => {
      const pr = PRESET[$('oc-stage').value];
      $('oc-peak').value = fromPeak(pr[0]);
      calc();
    });
    ['oc-peak', 'oc-ratio', 'oc-bytes', 'oc-ret', 'oc-comp', 'oc-snap', 'oc-rf'].forEach((id) => $(id).addEventListener('input', calc));
    $('oc-peak').value = fromPeak(PRESET[3][0]);
    calc();
  }

  /* ---------- Lab 4: row-key designer ---------- */
  function wireRowkey(root, ctx) {
    const $ = (id) => root.querySelector('#' + id);
    const r = sim.rng(11);
    const ND = 4000;
    const docs = Array.from({ length: ND }, (_, i) => ({ u: sim.fnv1a('doc' + i) / 4294967296, seq: i, rev: 1 + Math.floor(Math.pow(r(), 3) * 90000), id: (sim.fnv1a('d' + i) >>> 0).toString(16).padStart(8, '0') }));
    let maxSeq = ND, writes = 0, bounds, load, recent, lastKeys, tick = 0;
    const CAP = 10000;
    const reset = () => {
      const n = +$('rk-tab').value;
      bounds = Array.from({ length: n + 1 }, (_, i) => i / n);
      load = new Array(n).fill(0);
      recent = [];
      lastKeys = [];
      writes = 0;
      maxSeq = ND;
    };
    const tabOf = (x) => { let lo = 0, hi = bounds.length - 2; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (bounds[m] <= x) lo = m; else hi = m - 1; } return lo; };
    const pickDoc = (key) => {
      if (key === 'seq' || key === 'salt') {
        // recently created docs are the busy ones
        if (r() < 0.7) return docs[ND - 1 - Math.floor(r() * ND * 0.05)];
      }
      return docs[Math.floor(r() * ND)];
    };
    const gen = (key, viral) => {
      const d = viral ? docs[0] : pickDoc(key);
      d.rev++;
      writes++;
      let pos, k;
      const rv = String(d.rev);
      switch (key) {
        case 'good': pos = d.u + d.rev * 1e-12; k = `${d.id}-…#${rv.padStart(20, '0')}`; break;
        case 'unpad': pos = d.u + d.rev * 1e-12; k = `${d.id}-…#${rv}`; break;
        case 'ts': pos = 1 - 0.03 / (1 + writes * 1e-6); k = `${1764495000000 + writes}#${d.id}-…`; break;
        case 'seq': { const sq = viral ? d.seq : d.seq; pos = Math.min(0.99999, (sq + d.rev * 1e-9) / maxSeq); k = `${String(sq + 9000000).padStart(12, '0')}#${rv.padStart(20, '0')}`; break; }
        case 'rev': pos = Math.min(0.99999, Math.log10(d.rev + 1) / 5.2 + d.u * 1e-4); k = `${rv.padStart(20, '0')}#${d.id}-…`; break;
        case 'salt': { const salt = sim.fnv1a('s' + d.seq) % 64; pos = (salt + (d.seq / (maxSeq + 1))) / 64; k = `${String(salt).padStart(2, '0')}#${String(d.seq + 9000000).padStart(12, '0')}#${rv.padStart(20, '0')}`; break; }
      }
      return { pos: Math.min(0.999999, Math.max(0, pos)), k };
    };
    const VERDICT = {
      good: ['good', 'Random UUID prefix spreads writes uniformly; all ops of one doc are contiguous → open = 1 range scan, already in rev order. This is the canonical design.'],
      ts: ['bad', 'Monotonic timestamp prefix: every write goes to the <b>last</b> tablet. Auto-split just creates a new "last tablet" — the hotspot moves with it. And opening a doc needs a full scan (doc_id is not a prefix).'],
      seq: ['warn', 'Sequential doc ids: new docs are the busy ones and they all sort at the end → the tail tablet is hot. Splitting helps briefly; new docs keep landing past the last split.'],
      rev: ['bad', 'Rev-first key: writes cluster by "how old the doc is", and reading one doc means scanning the <b>whole table</b> filtering by doc_id. Never lead with a component you don\'t query by.'],
      salt: ['good', 'Salting (hash prefix) fixes the sequential-id hotspot; the salt is derived from the doc id so a reader can compute it → still one contiguous scan per doc.'],
      unpad: ['warn', 'Load is fine, but bytes sort lexicographically: "…#10" &lt; "…#9". The scan returns ops out of order → every reader must sort, and range bounds like rev &gt; 99 are wrong.'],
    };
    const step = () => {
      if (ctx.dead) return;
      tick++;
      const key = $('rk-key').value, rate = +$('rk-rate').value * 1000, viral = $('rk-viral').checked;
      const M = 400, w = rate / M;
      const inst = new Array(load.length).fill(0);
      for (let i = 0; i < M; i++) {
        const g = gen(key, false);
        const t = tabOf(g.pos);
        inst[t] += w;
        recent.push(g.pos);
        if (i % 50 === 0) lastKeys.push({ k: g.k, t, pos: g.pos });
      }
      if (viral) for (let i = 0; i < 40; i++) { const g = gen(key, true); const t = tabOf(g.pos); inst[t] += 2000 / 40; recent.push(g.pos); if (i === 0) lastKeys.push({ k: g.k + '  (viral)', t, pos: g.pos }); }
      if (key === 'seq' && tick % 2 === 0) maxSeq += 2;
      if (recent.length > 2000) recent = recent.slice(-2000);
      if (lastKeys.length > 10) lastKeys = lastKeys.slice(-10);
      for (let i = 0; i < load.length; i++) load[i] = load[i] * 0.6 + inst[i] * 0.4;
      if ($('rk-split').checked && tick % 4 === 0 && load.length < 48) {
        let h = 0;
        load.forEach((v, i) => { if (v > load[h]) h = i; });
        if (load[h] > CAP) {
          const inT = recent.filter((x) => x >= bounds[h] && x < bounds[h + 1]).sort((a, b) => a - b);
          const med = inT[inT.length >> 1];
          if (med > bounds[h] && med < bounds[h + 1]) {
            bounds.splice(h + 1, 0, med);
            load.splice(h, 1, load[h] / 2, load[h] / 2);
          }
        }
      }
      const max = Math.max(...load), avg = load.reduce((a, b) => a + b, 0) / load.length;
      sim.barChart($('rk-chart'), { labels: load.map((_, i) => (load.length <= 24 || i % 2 === 0 ? 'T' + (i + 1) : '')), values: load, yMax: Math.max(CAP * 1.3, max * 1.1), colors: load.map((v) => (v > CAP ? '#ef4444' : v > CAP * 0.6 ? '#f59e0b' : '#22c55e')), fmt: (v) => sim.fmt(v) + '/s' });
      setStat(root, 'rk-max', sim.fmt(max) + '/s', max > CAP ? 'bad' : max > CAP * 0.6 ? 'warn' : 'good');
      setStat(root, 'rk-skew', (max / (avg || 1)).toFixed(1) + '×', max / (avg || 1) > 4 ? 'bad' : max / (avg || 1) > 2 ? 'warn' : 'good');
      setStat(root, 'rk-n', String(load.length));
      setStat(root, 'rk-scan', key === 'rev' || key === 'ts' ? 'full scan' : '1 range', key === 'rev' || key === 'ts' ? 'bad' : 'good');
      setStat(root, 'rk-order', key === 'unpad' ? '10 < 9 ✗' : key === 'rev' || key === 'ts' ? 'n/a' : 'in order ✓', key === 'unpad' ? 'warn' : key === 'rev' || key === 'ts' ? 'bad' : 'good');
      let hot = 0; load.forEach((v, i) => { if (v > load[hot]) hot = i; });
      $('rk-keys').innerHTML = lastKeys.slice().sort((a, b) => a.pos - b.pos).map((x) => `<div class="${x.t === hot && max > CAP * 0.6 ? 'hot' : ''}">T${x.t + 1}  ${esc(x.k)}</div>`).join('');
      const v = VERDICT[key];
      $('rk-verdict').innerHTML = c.callout(v[0] === 'good' ? 'tip' : v[0] === 'bad' ? 'danger' : 'warn', 'Verdict', v[1] + (viral ? '<br><br><b>Viral doc:</b> +2 K writes/s on one key range. Storage can split it, but all those ops are sequenced by <b>one owner</b> — a hot doc is a compute problem (S4 hot-doc mode), not a storage one.' : ''));
    };
    $('rk-rate').addEventListener('input', () => { $('rk-rate-v').textContent = $('rk-rate').value + 'K/s'; });
    $('rk-tab').addEventListener('input', () => { $('rk-tab-v').textContent = $('rk-tab').value; reset(); });
    $('rk-key').addEventListener('change', reset);
    $('rk-reset').addEventListener('click', reset);
    $('rk-rate-v').textContent = $('rk-rate').value + 'K/s';
    $('rk-tab-v').textContent = $('rk-tab').value;
    reset();
    step();
    ctx.interval(step, 250);
  }

  CA.register({
    id: 'database-at-every-stage',
    title: 'The Database at Every Stage',
    section: 'journey',
    order: 60,
    level: 'Expert',
    minutes: 50,
    labs: 4,
    tags: ['database', 'schema', 'ERD', 'DDL', 'Postgres', 'Bigtable', 'Spanner', 'Cassandra', 'sharding', 'migration', 'op log', 'row key'],
    summary: 'The same co-edited doc, stage by stage: ERDs with diffs, full DDL, sample rows, exact queries and indexes, sizes, what breaks, and the online migration to the next stage — plus four labs.',
    render(root, ctx) {
      root.innerHTML = STYLE + S.intro() + S.explorer() + [0, 1, 2, 3, 4, 5].map(S.stage).join('') + S.planner() + S.calc() + S.rowkey() + S.playbook() + S.dialogue() + S.scenarios() + S.hard() + c.quiz(QUIZ) + c.takeaways(TAKEAWAYS);
      root.querySelectorAll('[data-go]').forEach((a) => a.addEventListener('click', (e) => {
        e.preventDefault();
        const h = root.querySelector('#db-s' + a.getAttribute('data-go'));
        if (h) h.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }));
      wireExplorer(root, ctx);
      wirePlanner(root, ctx);
      wireCalc(root, ctx);
      wireRowkey(root, ctx);
    },
  });
})();
