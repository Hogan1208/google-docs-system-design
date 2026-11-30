/* Module 14 — Permissions & Sharing: ACLs, link sharing, domain policy, Zanzibar, zookies, live revocation */
(function () {
  const { c, sim } = CA;

  const CODE = {
    sqlS1: `
-- S1/S2: ACL lives next to the doc in Postgres (DESIGN.md schema)
CREATE TABLE doc_acl (
  doc_id          UUID NOT NULL REFERENCES documents(id),
  principal_type  TEXT NOT NULL CHECK (principal_type IN ('user','group','domain','anyone')),
  principal_id    TEXT NOT NULL,            -- '42' | 'eng@acme.com' | 'acme.com' | '*'
  role            TEXT NOT NULL CHECK (role IN ('owner','editor','commenter','viewer')),
  PRIMARY KEY (doc_id, principal_type, principal_id)
);
-- extension (not in the S1 core schema): group membership, cached per user
CREATE TABLE group_members (group_id TEXT, user_id BIGINT, PRIMARY KEY (group_id, user_id));
CREATE INDEX group_members_by_user ON group_members (user_id);

-- check: effective role of user 42 (domain acme.com) on doc $1  →  one index range scan, ~0.3 ms
SELECT max(CASE role WHEN 'owner' THEN 4 WHEN 'editor' THEN 3
                     WHEN 'commenter' THEN 2 ELSE 1 END) AS lvl
  FROM doc_acl
 WHERE doc_id = $1
   AND (   (principal_type = 'user'   AND principal_id = '42')
        OR (principal_type = 'group'  AND principal_id = ANY($2))   -- $2 = user's groups (cached)
        OR (principal_type = 'domain' AND principal_id = 'acme.com')
        OR (principal_type = 'anyone'));

-- "Shared with me" at S2: the painful one — needs an index by principal, not by doc
CREATE INDEX doc_acl_by_principal ON doc_acl (principal_type, principal_id);
SELECT d.id, d.title, a.role FROM doc_acl a JOIN documents d ON d.id = a.doc_id
 WHERE a.principal_type = 'user' AND a.principal_id = '42' AND d.deleted_at IS NULL
 ORDER BY d.updated_at DESC LIMIT 50;      -- group shares are NOT covered → second query + merge`,

    tuples: `
-- S3+: Zanzibar-style relation tuples  (namespace, object_id, relation, subject)
('doc',    'roadmap',    'owner',     'user:alice')
('doc',    'roadmap',    'editor',    'user:bob')
('doc',    'roadmap',    'parent',    'folder:eng-plans')        -- inheritance edge
('doc',    'roadmap',    'commenter', 'domain:acme.com#member')  -- "anyone at acme with the link can comment"
('folder', 'eng-plans',  'viewer',    'group:eng#member')        -- userset subject (group)
('group',  'eng',        'member',    'group:eng-sre#member')    -- nested group
('group',  'eng-sre',    'member',    'user:erin')
('doc',    'launch',     'viewer',    'user:*')                  -- "anyone with the link"

-- Storage (Spanner at S5, one table per namespace in the paper), primary key orders reads:
CREATE TABLE relation_tuples (
  namespace   STRING(64)  NOT NULL,
  object_id   STRING(256) NOT NULL,
  relation    STRING(64)  NOT NULL,
  subject     STRING(512) NOT NULL,      -- 'user:42' or 'group:eng#member'
  commit_ts   TIMESTAMP   NOT NULL OPTIONS (allow_commit_timestamp = true),
) PRIMARY KEY (namespace, object_id, relation, subject);
-- check reads: WHERE namespace=? AND object_id=? AND relation=?  (a tiny range scan, at a snapshot ts)`,

    nsConfig: `
# Zanzibar namespace config for "doc" (folder is identical; group/domain only have "member")
name: "doc"
relation { name: "owner" }
relation { name: "parent" }                      # doc -> folder edge
relation {
  name: "editor"
  userset_rewrite { union {
    child { _this {} }                           # direct tuples doc:X#editor@...
    child { computed_userset { relation: "owner" } }        # owners can edit
    child { tuple_to_userset {                   # editors of the parent folder can edit
      tupleset { relation: "parent" }
      computed_userset { object: $TUPLE_USERSET_OBJECT  relation: "editor" } } }
  } }
}
relation { name: "commenter"  userset_rewrite { union {
  child { _this {} } child { computed_userset { relation: "editor" } }
  child { tuple_to_userset { tupleset { relation: "parent" }
          computed_userset { object: $TUPLE_USERSET_OBJECT relation: "commenter" } } } } } }
relation { name: "viewer"     userset_rewrite { union {
  child { _this {} } child { computed_userset { relation: "commenter" } }
  child { tuple_to_userset { tupleset { relation: "parent" }
          computed_userset { object: $TUPLE_USERSET_OBJECT relation: "viewer" } } } } } }`,

    spicedb: `
// The same model in a modern open-source Zanzibar (SpiceDB / Authzed schema)
definition user {}
definition domain { relation member: user }
definition group  { relation member: user | group#member }
definition folder {
  relation parent: folder
  relation owner: user
  relation editor: user | group#member | domain#member
  relation commenter: user | group#member | domain#member
  relation viewer: user | user:* | group#member | domain#member
  permission edit    = owner + editor + parent->edit
  permission comment = edit + commenter + parent->comment
  permission view    = comment + viewer + parent->view
}
definition doc {
  relation parent: folder
  relation owner: user
  relation editor: user | group#member | domain#member
  relation commenter: user | group#member | domain#member
  relation viewer: user | user:* | group#member | domain#member
  permission edit    = owner + editor + parent->edit
  permission comment = edit + commenter + parent->comment
  permission view    = comment + viewer + parent->view
}`,

    goCheck: `
// Check(obj#rel@user) at snapshot snap. Union children run in PARALLEL; the first TRUE wins.
func (e *Engine) Check(ctx context.Context, obj Object, rel, user string, snap Timestamp, depth int) (bool, error) {
	if depth > 25 {
		return false, ErrMaxDepth // cycles in group graphs exist in the wild
	}
	key := fmt.Sprintf("%s#%s@%s@%d", obj, rel, user, snap.Quantize(e.quantum))
	if v, ok := e.cache.Get(key); ok { // distributed cache, consistent-hashed by key
		return v, nil
	}
	v, err, _ := e.inflight.Do(key, func() (any, error) { // collapse duplicate concurrent checks
		rw := e.config.Rewrite(obj.Namespace, rel) // _this | computed_userset | tuple_to_userset
		ctx, cancel := context.WithCancel(ctx)
		defer cancel() // cancels slower siblings once one branch returns true
		out := make(chan bool, len(rw.Children))
		for _, ch := range rw.Children {
			ch := ch
			go func() { ok, _ := e.evalChild(ctx, ch, obj, rel, user, snap, depth+1); out <- ok }()
		}
		for range rw.Children {
			if <-out {
				return true, nil
			}
		}
		return false, nil
	})
	if err != nil {
		return false, err // caller FAILS CLOSED
	}
	e.cache.Put(key, v.(bool))
	return v.(bool), nil
}`,

    javaRevoke: `
// Doc session server: called (RPC) by the acl-changes router for docs it currently owns.
public void onAclChanged(UUID docId, Zookie zookie) {
  DocSession s = sessions.get(docId);
  if (s == null) return;                          // not open here: nothing live to revoke
  for (Connection conn : s.connections()) {
    // consistency: evaluate AT LEAST as fresh as the ACL write that triggered this
    Role now = authz.effectiveRole(conn.userId(), docId, Consistency.atLeastAsFresh(zookie));
    if (now == Role.NONE) {
      s.dropPendingOps(conn);                     // in-flight ops from this socket are rejected
      conn.send(Msg.error("ACCESS_REVOKED"));
      conn.close(4403, "access_revoked");         // client: switch to "no access" screen, keep local text
    } else if (now.rank() < conn.role().rank()) {
      conn.setRole(now);                          // server-side gate changes FIRST
      conn.send(Msg.roleChanged(now));            // then the UI goes read-only / comment-only
    }
  }
}
// Safety net: every session re-validates every 5 min and on every reconnect / resync.`,

    pyPolicy: `
def effective_access(user, doc, org):
    """Return (role, reason). Explicit grants and link grants are unioned; org policy can only REMOVE."""
    grants = []
    grants += [(r, "explicit share")  for r in doc.explicit_roles(user)]          # user + groups
    if doc.general_access == "domain" and user.domain == org.domain and user.has_link(doc):
        grants.append((doc.link_role, "domain link"))
    if doc.general_access == "anyone" and user.has_link(doc):
        if not org.allow_anyone_links:
            return best(grants, default=("none", "anyone-links disabled by org policy"))
        grants.append((doc.link_role, "anyone with the link"))
    role, why = best(grants, default=("none", "no grant"))
    if user.domain != org.domain and not org.allow_external_sharing and role != "none":
        return ("none", "external sharing blocked by " + org.domain + " policy")
    return (role, why)`,

    redis: `
# Session-level role cache on the doc session server (not Redis — in memory, per connection)
#   conn.role = 'editor'  (decided at open, with a fresh check)
# ACL check cache in front of the authz service (S4): key includes the snapshot
SET  acl:check:doc:roadmap#edit@user:bob@ts=1732970000  1  PX 10000
# Negative results are cached too (shorter TTL) — the hot path is "user without access probing"
SET  acl:check:doc:secret#view@user:mallory@ts=1732970000 0 PX 2000`,
  };

  // ---------- Zanzibar mini-engine (used by the playground) ----------
  const REL_IMPLIES = { owner: null, editor: 'owner', commenter: 'editor', viewer: 'commenter' };
  const RELS = ['owner', 'editor', 'commenter', 'viewer'];
  const typeOf = (o) => o.split(':')[0];

  function seedTuples() {
    return [
      ['doc:roadmap', 'owner', 'user:alice'],
      ['doc:roadmap', 'editor', 'user:bob'],
      ['doc:roadmap', 'parent', 'folder:eng-plans'],
      ['doc:roadmap', 'commenter', 'domain:acme.com#member'],
      ['folder:eng-plans', 'editor', 'user:carol'],
      ['folder:eng-plans', 'viewer', 'group:eng#member'],
      ['group:eng', 'member', 'user:dave'],
      ['group:eng', 'member', 'group:eng-sre#member'],
      ['group:eng-sre', 'member', 'user:erin'],
      ['domain:acme.com', 'member', 'user:frank'],
      ['doc:budget', 'owner', 'user:alice'],
      ['doc:budget', 'parent', 'folder:finance'],
      ['folder:finance', 'viewer', 'group:finance#member'],
      ['group:finance', 'member', 'user:gina'],
      ['doc:launch', 'viewer', 'user:*'],
    ].map(([o, r, s]) => ({ o, r, s }));
  }

  function mkEngine(S) {
    // S = { tuples, cache:Map, cacheOn, snap, reads, hits, misses }
    const isRoleRel = (o, r) => (typeOf(o) === 'doc' || typeOf(o) === 'folder') && RELS.includes(r);
    function read(o, r) { S.reads++; return S.tuples.filter((t) => t.o === o && t.r === r); }

    function check(o, r, u, depth, path) {
      const key = o + '#' + r + '@' + u;
      const node = { label: o + '#' + r, kind: 'check', kids: [], res: false, lat: 0.3 };
      const ck = key + '@' + S.snap;
      if (S.cacheOn && S.cache.has(ck)) {
        S.hits++; node.res = S.cache.get(ck); node.cached = true; node.lat = 0.05; node.sub = 'cache hit';
        return node;
      }
      S.misses++;
      if (depth > 12 || path.has(key)) { node.sub = 'cycle → false'; return node; }
      path = new Set(path); path.add(key);
      const names = ['this'], fns = [];
      fns.push(() => {
        const ts = read(o, r);
        const b = { label: 'this', sub: ts.length + ' tuple(s)', kind: 'op', kids: [], res: false, lat: 1.5 };
        const others = [];
        for (const t of ts) {
          if (b.res) { b.kids.push({ label: t.s, sub: 'skipped', kind: 'skip', kids: [] }); continue; }
          if (t.s === u || t.s === 'user:*') {
            b.kids.push({ label: t.s, sub: t.s === 'user:*' ? 'anyone ✓' : 'match ✓', kind: 'leaf', res: true, kids: [] });
            b.res = true;
          } else if (t.s.includes('#')) {
            const [so, sr] = t.s.split('#');
            const ch = check(so, sr, u, depth + 1, path);
            b.kids.push(ch); if (ch.res) b.res = true;
          } else others.push(t.s);
        }
        if (others.length) b.kids.push({ label: others.length === 1 ? others[0] : others.length + ' other users', sub: 'not ' + u, kind: 'leaf', res: false, kids: [] });
        return b;
      });
      if (isRoleRel(o, r) && REL_IMPLIES[r]) {
        names.push('computed');
        fns.push(() => {
          const ch = check(o, REL_IMPLIES[r], u, depth + 1, path);
          return { label: 'computed', sub: r + ' ⊇ ' + REL_IMPLIES[r], kind: 'op', kids: [ch], res: ch.res, lat: 0 };
        });
      }
      if (isRoleRel(o, r)) {
        names.push('parent→' + r);
        fns.push(() => {
          const ps = read(o, 'parent');
          const b = { label: 'parent→' + r, sub: ps.length + ' parent(s)', kind: 'op', kids: [], res: false, lat: 1.5 };
          for (const p of ps) {
            if (b.res) { b.kids.push({ label: p.s + '#' + r, sub: 'skipped', kind: 'skip', kids: [] }); continue; }
            const ch = check(p.s, r, u, depth + 1, path);
            b.kids.push(ch); if (ch.res) b.res = true;
          }
          return b;
        });
      }
      for (let i = 0; i < fns.length; i++) {
        if (node.res) { node.kids.push({ label: names[i], sub: 'short-circuit', kind: 'skip', kids: [] }); continue; }
        const b = fns[i](); node.kids.push(b); if (b.res) node.res = true;
      }
      if (S.cacheOn) S.cache.set(ck, node.res);
      return node;
    }

    function expand(o, r, depth, path, users) {
      const key = o + '#' + r;
      const node = { label: key, kind: 'check', kids: [], res: true };
      if (depth > 12 || path.has(key)) { node.sub = 'cycle'; return node; }
      path = new Set(path); path.add(key);
      const ts = read(o, r);
      const b = { label: 'this', sub: ts.length + ' tuple(s)', kind: 'op', kids: [], res: true };
      for (const t of ts) {
        if (t.s.includes('#')) { const [so, sr] = t.s.split('#'); b.kids.push(expand(so, sr, depth + 1, path, users)); }
        else { users.add(t.s); b.kids.push({ label: t.s, sub: t.s === 'user:*' ? 'anyone' : 'user', kind: 'leaf', res: true, kids: [] }); }
      }
      if (b.kids.length) node.kids.push(b);
      if (isRoleRel(o, r) && REL_IMPLIES[r]) node.kids.push({ label: 'computed', sub: '← ' + REL_IMPLIES[r], kind: 'op', res: true, kids: [expand(o, REL_IMPLIES[r], depth + 1, path, users)] });
      if (isRoleRel(o, r)) {
        const ps = read(o, 'parent');
        if (ps.length) node.kids.push({ label: 'parent→' + r, sub: ps.length + ' parent(s)', kind: 'op', res: true, kids: ps.map((p) => expand(p.s, r, depth + 1, path, users)) });
      }
      return node;
    }
    return { check, expand };
  }

  // fold empty / pass-through rewrite nodes so the tree stays readable
  function fold(n) {
    if (!n.kids) return n;
    let kids = [];
    for (let k of n.kids) {
      k = fold(k);
      if (k.kind === 'op' && !k.kids.length && k.kind !== 'skip') continue;        // "this: 0 tuples", no parents
      if (k.kind === 'op' && k.kids.length === 1 && k.kids[0].kind !== 'skip') {  // pass-through
        const only = k.kids[0];
        only.via = k.label + (k.label === 'this' ? '' : '');
        only.lat = (only.lat || 0) + (k.lat || 0);
        kids.push(only); continue;
      }
      kids.push(k);
    }
    n.kids = kids;
    return n;
  }
  function latOf(n) {
    const own = n.lat || 0;
    if (!n.kids || !n.kids.length || n.cached) return own;
    return own + Math.max(0, ...n.kids.map(latOf));
  }
  function depthOf(n) { return 1 + (n.kids && n.kids.length ? Math.max(...n.kids.map(depthOf)) : 0); }

  // tidy-ish tree layout → SVG string, nodes fade in in evaluation (DFS) order
  function treeSvg(rootNode) {
    const NW = 150, NH = 38, GX = 10, GY = 62;
    let order = 0;
    function leaves(n) { n._l = n.kids && n.kids.length ? n.kids.reduce((a, k) => a + leaves(k), 0) : 1; return n._l; }
    leaves(rootNode);
    const nodes = [], edges = [];
    function place(n, x0, d) {
      n._o = order++;
      const w = n._l * (NW + GX);
      n._x = x0 + w / 2; n._y = 14 + d * GY;
      nodes.push(n);
      let x = x0;
      for (const k of n.kids || []) { place(k, x, d + 1); edges.push([n, k]); x += k._l * (NW + GX); }
    }
    place(rootNode, 0, 0);
    const W = Math.max(rootNode._l * (NW + GX), 400), H = 14 + depthOf(rootNode) * GY;
    const esc = c.esc;
    const trunc = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
    const col = (n) => n.kind === 'skip' ? '#475569' : n.cached ? '#60a5fa' : n.res ? '#22c55e' : '#ef4444';
    let s = `<svg class="ps-tree" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">`;
    for (const [a, b] of edges) {
      s += `<path class="ps-fade" style="animation-delay:${b._o * 70}ms" d="M${a._x},${a._y + NH} C${a._x},${a._y + NH + 20} ${b._x},${b._y - 20} ${b._x},${b._y}" stroke="${col(b)}" stroke-opacity=".55" fill="none" stroke-width="${b.res && b.kind !== 'skip' ? 2 : 1.2}" ${b.kind === 'skip' ? 'stroke-dasharray="4 4"' : ''}/>`;
    }
    for (const n of nodes) {
      const x = n._x - NW / 2, y = n._y;
      const isOp = n.kind === 'op';
      const fill = n.kind === 'skip' ? '#0f172a' : isOp ? '#1e1b4b' : n.kind === 'leaf' ? (n.res ? '#052e16' : '#2a0f12') : '#0f1b33';
      s += `<g class="ps-fade" style="animation-delay:${n._o * 70}ms">`;
      s += `<rect x="${x}" y="${y}" width="${NW}" height="${NH}" rx="${isOp ? 18 : 7}" fill="${fill}" stroke="${col(n)}" stroke-width="${n.kind === 'check' ? 1.8 : 1.2}" ${n.kind === 'skip' ? 'stroke-dasharray="4 3"' : ''}/>`;
      s += `<text x="${n._x}" y="${y + 16}" text-anchor="middle" font-size="11.5" font-family="ui-monospace,Menlo,monospace" fill="${n.kind === 'skip' ? '#64748b' : '#e2e8f0'}">${esc(trunc(n.label, 22))}</text>`;
      const sub = (n.via ? n.via + ' · ' : '') + (n.sub || (n.kind === 'check' ? (n.res ? 'TRUE' : 'false') : n.res ? '✓' : '✗'));
      s += `<text x="${n._x}" y="${y + 30}" text-anchor="middle" font-size="10" fill="${col(n)}">${esc(trunc(sub, 26))}</text>`;
      s += `</g>`;
    }
    return s + '</svg>';
  }

  // ---------- policy matrix model ----------
  const PERSONAS = [
    { id: 'alice', name: 'Alice', dom: 'acme.com', link: true, explicit: 'owner', note: 'owner' },
    { id: 'bob', name: 'Bob', dom: 'acme.com', link: true, explicit: 'editor', note: 'shared directly' },
    { id: 'gina', name: 'Gina', dom: 'acme.com', link: false, explicit: null, group: 'commenter', note: 'in group eng@ (commenter)' },
    { id: 'carol', name: 'Carol', dom: 'acme.com', link: true, explicit: null, note: 'colleague, has the link' },
    { id: 'dave', name: 'Dave', dom: 'acme.com', link: false, explicit: null, note: 'colleague, no link' },
    { id: 'erin', name: 'Erin', dom: 'partner.io', link: true, explicit: 'viewer', note: 'external, shared directly' },
    { id: 'frank', name: 'Frank', dom: 'gmail.com', link: true, explicit: null, note: 'external, link forwarded' },
    { id: 'anon', name: 'Anonymous', dom: null, link: true, explicit: null, note: 'not signed in, has link' },
  ];
  const RANK = { none: 0, viewer: 1, commenter: 2, editor: 3, owner: 4 };
  function policyEval(p, cfg) {
    const grants = [];
    if (p.explicit) grants.push([p.explicit, 'explicit share']);
    if (p.group) grants.push([p.group, 'group share']);
    let linkNote = '';
    const access = cfg.access === 'anyone' && !cfg.allowAnyone ? 'domain' : cfg.access;
    if (cfg.access === 'anyone' && !cfg.allowAnyone) linkNote = 'anyone-links disabled by org → treated as domain';
    if (access === 'domain' && p.dom === 'acme.com') {
      if (p.link) grants.push([cfg.linkRole, 'acme.com link']);
      else if (cfg.discoverable) grants.push([cfg.linkRole, 'discoverable in acme.com search']);
    }
    if (access === 'anyone' && p.link) grants.push([cfg.linkRole, 'anyone with the link']);
    let best = ['none', 'no grant'];
    for (const g of grants) if (RANK[g[0]] > RANK[best[0]]) best = g;
    if (p.dom && p.dom !== 'acme.com' && !cfg.allowExternal && best[0] !== 'none') best = ['none', 'external access blocked by acme.com policy'];
    if (!p.dom && best[0] !== 'none' && !cfg.allowAnyone) best = ['none', 'sign-in required'];
    return { role: best[0], why: best[1] + (linkNote && best[1].includes('link') ? ' (' + linkNote + ')' : ''), linkNote };
  }

  // ======================= HTML =======================
  function htmlStyle() {
    return `
<style>
  .m-permissions-sharing .ps-row { display:flex; flex-wrap:wrap; gap:8px 14px; align-items:center; margin:8px 0; }
  .m-permissions-sharing select, .m-permissions-sharing input[type=text] { background:#0b1324; color:var(--text); border:1px solid var(--border); border-radius:6px; padding:4px 6px; font-family:var(--mono); font-size:12.5px; }
  .m-permissions-sharing .ps-split { display:grid; grid-template-columns: 300px minmax(0,1fr); gap:14px; }
  @media (max-width: 1000px) { .m-permissions-sharing .ps-split { grid-template-columns: 1fr; } }
  .m-permissions-sharing .ps-tuples { max-height:420px; overflow-y:auto; background:#050913; border:1px solid var(--border); border-radius:8px; padding:6px; font-family:var(--mono); font-size:11.5px; }
  .m-permissions-sharing .ps-tuple { display:flex; justify-content:space-between; gap:6px; padding:2px 4px; border-radius:4px; word-break:break-all; }
  .m-permissions-sharing .ps-tuple:hover { background:#111a2e; }
  .m-permissions-sharing .ps-tuple .o { color:#93c5fd; } .m-permissions-sharing .ps-tuple .r { color:#c4b5fd; } .m-permissions-sharing .ps-tuple .s { color:#fcd34d; }
  .m-permissions-sharing .ps-tuple button { background:none; border:0; color:#f87171; cursor:pointer; font-size:13px; padding:0 4px; }
  .m-permissions-sharing .ps-tuple.new { animation: psNew 1.6s ease-out; }
  @keyframes psNew { from { background:#14532d; } to { background:transparent; } }
  .m-permissions-sharing .ps-treebox { overflow:auto; max-height:520px; height:520px; background:#070b16; border:1px solid var(--border); border-radius:8px; padding:8px; min-height:160px; }
  .m-permissions-sharing .ps-fade { opacity:0; animation: psIn .35s ease-out forwards; }
  @keyframes psIn { from { opacity:0; transform: translateY(-4px); } to { opacity:1; transform:none; } }
  .m-permissions-sharing .ps-verdict { font-weight:800; font-family:var(--mono); padding:3px 10px; border-radius:6px; display:inline-block; }
  .m-permissions-sharing .ps-verdict.yes { background:#14532d; color:#bbf7d0; } .m-permissions-sharing .ps-verdict.no { background:#7f1d1d; color:#fecaca; }
  .m-permissions-sharing .ps-verdict.neutral { background:#1e293b; color:#cbd5e1; }
  .m-permissions-sharing .ps-legend { display:flex; gap:14px; flex-wrap:wrap; font-size:12px; color:var(--muted); margin:6px 0; }
  .m-permissions-sharing .ps-legend i { display:inline-block; width:12px; height:12px; border-radius:3px; margin-right:5px; vertical-align:-2px; border:2px solid; }
  .m-permissions-sharing .ps-svgwrap { background:#070b16; border:1px solid var(--border); border-radius:8px; padding:6px; }
  .m-permissions-sharing .ps-svgwrap svg { width:100%; height:auto; display:block; }
  .m-permissions-sharing .ps-clients { display:grid; grid-template-columns: repeat(3, 1fr); gap:12px; margin:10px 0; }
  @media (max-width: 900px) { .m-permissions-sharing .ps-clients { grid-template-columns: 1fr; } }
  .m-permissions-sharing .ps-client { border:2px solid var(--border); border-radius:10px; padding:10px 12px; background:var(--bg2); transition: border-color .3s, opacity .3s; }
  .m-permissions-sharing .ps-client.editor { border-color:#22c55e; } .m-permissions-sharing .ps-client.viewer, .m-permissions-sharing .ps-client.commenter { border-color:#eab308; }
  .m-permissions-sharing .ps-client.closed { border-color:#ef4444; opacity:.8; } .m-permissions-sharing .ps-client.offline { border-color:#64748b; border-style:dashed; }
  .m-permissions-sharing .ps-client h4 { margin:0 0 4px; display:flex; justify-content:space-between; align-items:center; }
  .m-permissions-sharing .ps-client .ps-doc { font-family:var(--mono); font-size:11.5px; background:#050913; border-radius:6px; padding:6px; height:66px; overflow:hidden; color:#cbd5e1; word-break:break-all; }
  .m-permissions-sharing .ps-client .ps-kv { font-size:12px; color:var(--muted); display:grid; grid-template-columns: 1fr auto; gap:0 10px; margin-top:6px; }
  .m-permissions-sharing .ps-client .ps-kv b { color:var(--text); font-family:var(--mono); }
  .m-permissions-sharing .ps-dot { width:9px; height:9px; border-radius:50%; display:inline-block; margin-right:5px; }
  .m-permissions-sharing table.ps-matrix td, .m-permissions-sharing table.ps-matrix th { font-size:12.5px; padding:5px 8px; }
  .m-permissions-sharing .ps-role { font-family:var(--mono); font-weight:700; padding:1px 8px; border-radius:999px; font-size:11.5px; }
  .m-permissions-sharing .ps-role.owner { background:#312e81; color:#c7d2fe; } .m-permissions-sharing .ps-role.editor { background:#14532d; color:#bbf7d0; }
  .m-permissions-sharing .ps-role.commenter { background:#713f12; color:#fde68a; } .m-permissions-sharing .ps-role.viewer { background:#1e3a8a; color:#bfdbfe; }
  .m-permissions-sharing .ps-role.none { background:#3f1d1d; color:#fca5a5; }
  .m-permissions-sharing .ps-tuplelist { font-family:var(--mono); font-size:12px; background:#050913; border:1px solid var(--border); border-radius:8px; padding:8px 10px; color:#fcd34d; }
  .m-permissions-sharing .ps-changed { animation: psNew 1.4s ease-out; }
</style>`;
  }

  function htmlIntro() {
    return `
<h2>1. Why sharing is a staff-level problem</h2>
<p>"Who can see this doc?" looks like one <code>WHERE</code> clause. In Google Docs it is asked on <b>every open, every socket, every op, every search result, every image URL and every notification</b> — and the answer must be <b>correct within seconds of a change</b>, even across replicas and regions.</p>
${c.stats([
  { label: 'Doc opens/s at S5 (1 check each, minimum)', value: '1 M', tone: 'warn' },
  { label: 'Authz checks/s incl. search, comments, blobs', value: '~3–5 M' },
  { label: 'Relation tuples (20 B docs × ~4)', value: '~80 B', tone: 'warn' },
  { label: 'Check latency budget inside open', value: 'p95 < 10 ms', tone: 'good' },
])}
${c.table(['Where access is decided', 'Question asked', 'Rate at S5', 'If it is wrong'], [
  ['Doc open (HTTP + socket join)', 'can <i>u</i> view / comment / edit <i>d</i>?', '1 M/s', 'data leak or locked-out user'],
  ['Every op on the socket', 'is this socket still allowed to send <i>this kind</i> of op?', '15 M msgs/s (no RPC! cached role)', 'removed user keeps typing'],
  ['Search / "Shared with me"', 'which of 10⁹ docs can <i>u</i> see?', '~100 K queries/s', 'titles leak in search'],
  ['Images & exports', 'signed URL for blob of <i>d</i>?', '~500 K/s', 'URL keeps working after unshare'],
  ['@mention / comment email', 'does the recipient have access?', '~5 K/s', 'doc contents emailed to an outsider'],
])}
${c.callout('key', 'The three hard parts', `
<ol style="margin:4px 0">
<li><b>Graph, not a list</b>: groups inside groups, folders inside folders, domains, "anyone with the link" — a check is a graph search.</li>
<li><b>Freshness</b>: caches and replicas make checks fast but stale; a stale "yes" right after "remove Bob" is the <b>new-enemy problem</b>.</li>
<li><b>Live sessions</b>: a check at open is not enough — Bob may have had the doc open for 3 hours when you removed him.</li>
</ol>`)}

<h2>2. The access model: roles, principals, inheritance</h2>
<div class="grid-2">
<div>
${c.table(['Capability', 'owner', 'editor', 'commenter', 'viewer'], [
  ['Read content, presence', '✅', '✅', '✅', '✅'],
  ['See comments', '✅', '✅', '✅', '⚙️ (setting)'],
  ['Add comment / suggestion op', '✅', '✅', '✅', '❌'],
  ['Edit op (insert / delete / format)', '✅', '✅', '❌', '❌'],
  ['Accept / reject suggestions', '✅', '✅', '❌', '❌'],
  ['Share / change link setting', '✅', '⚙️ (owner can disable)', '❌', '❌'],
  ['Download / print / copy', '✅', '✅', '⚙️', '⚙️'],
  ['Delete, transfer ownership', '✅', '❌', '❌', '❌'],
])}
</div>
<div>
${c.diagram(`principals                          objects
──────────                          ───────
user:42  ────────┐
group:eng ──┐    │  editor          ┌──────────────┐
  └ group:eng-sre│ ───────────────▶ │ doc:roadmap  │
domain:acme.com ─┼─ commenter ────▶ │              │
user:* (link) ───┘                  └──────┬───────┘
                                     parent │
                                    ┌──────▼───────┐  viewer
                                    │folder:plans  │◀──── group:eng#member
                                    └──────┬───────┘
                                     parent │  (shared drive)
                                    ┌──────▼───────┐  editor
                                    │drive:eng     │◀──── group:eng-leads#member
                                    └──────────────┘
effective role = MAX over every path from user to doc`, 'Roles are ordered (owner ⊇ editor ⊇ commenter ⊇ viewer); access is the max over all paths.')}
</div>
</div>
<p>Two rules keep the model sane: <b>roles are monotone</b> (higher role includes lower), and <b>grants only add</b> — the only things that subtract are <b>org policies</b> (block external, disable "anyone" links) and removing a tuple. No "deny" entries: deny-overrides makes checks non-monotone and caching much harder.</p>
${c.details('Why not per-op ACL checks against the database?', `
<p>15 M op messages/s × 1 authz RPC = 15 M extra RPC/s and +2–10 ms on the hottest path. Instead the doc session server decides the socket's role <b>once at join</b> (fresh check), stores it on the connection, gates each op locally (<code>op.kind ∈ allowed(conn.role)</code>, nanoseconds) and <b>re-evaluates when an ACL change event arrives</b> — section 7.</p>`)}`;
  }

  function htmlDb() {
    return `
<h2>3. The ACL database at every stage</h2>
<p>Same question, five storage answers. The trigger for each change is a number, not fashion.</p>
${c.tabs([
  { label: 'S0', html: `
<p><b>1 VM, Postgres.</b> Access = <code>documents.owner_id</code>. Sharing doesn't exist yet; the "Share" button is a 403.</p>
${c.code(`SELECT id, content FROM documents WHERE id = $1 AND owner_id = $2;   -- the whole authz system`, { lang: 'sql', title: 'S0 check' })}` },
  { label: 'S1–S2', html: `
<p><b><code>doc_acl</code> next to <code>documents</code></b>. Groups via a <code>group_members</code> table cached per user. 3 K opens/s at S2 → 3 K tiny index scans/s: trivial for Postgres.</p>
${c.code(CODE.sqlS1, { lang: 'sql', title: 'doc_acl, check query, "Shared with me"' })}
${c.callout('warn', 'What breaks', 'Folder inheritance (recursive CTE per open), nested groups (recursive), and "Shared with me" needs an index by principal while checks need an index by doc — two access patterns, one table. At S3 docs are sharded by <code>doc_id</code>, so "by principal" becomes a scatter-gather over 64 shards.')}` },
  { label: 'S3', html: `
<p><b>ACL moves out into an authz service (Zanzibar-style)</b>: relation tuples + namespace configs + check/expand APIs, with its own storage and caches. <code>doc_acl</code> on the doc shard is kept as the <b>write-side source</b> for a while (dual-write), then retired.</p>
${c.code(CODE.tuples, { lang: 'sql', title: 'relation tuples' })}
${c.table(['Store', 'Key', 'Serves'], [
  ['authz tuples (sharded by object)', '<code>(namespace, object_id, relation, subject)</code>', 'check / expand'],
  ['<code>user_docs</code> (sharded by <code>user_id</code>)', '<code>(user_id, doc_id)</code> + role, title', '"Shared with me", "Recent" — fed async from <code>acl-changes</code>'],
  ['Elasticsearch <code>docs</code>', '<code>acl_principals[]</code> per doc', 'ACL-filtered search (see <a href="#/search-indexing">Search</a>)'],
  ['Kafka <code>acl-changes</code>', 'key = <code>doc_id</code>', 'revocation, user_docs, search, notifications'],
])}` },
  { label: 'S4', html: `
<p><b>Caches + routing.</b> ACL-check cache keyed by <code>(object#relation@user, snapshot)</code>, group-membership index (Leopard-style: precomputed flattened <code>group → users</code> sets) so nested groups resolve in one lookup, and <code>doc_routes</code> to deliver revocations to the right doc session server.</p>
${c.code(CODE.redis, { lang: 'redis', title: 'check cache entries' })}
${c.code(`-- Leopard-style flattened membership index (maintained from group changes)
-- (user_id, group_id) for every group the user is TRANSITIVELY in
CREATE TABLE group_closure (user_id STRING(64), group_id STRING(128), PRIMARY KEY (user_id, group_id));
-- check(user:erin, group:eng#member) = point lookup instead of a recursive walk`, { lang: 'sql', title: 'nested groups at S4' })}` },
  { label: 'S5', html: `
<p><b>Tuples in Spanner</b> (global, externally consistent): every ACL write gets a TrueTime commit timestamp, so "remove Bob" is ordered before "add secret paragraph" <i>everywhere</i>. Checks read at a snapshot from the nearest replica; a <b>zookie</b> (encoded timestamp) says "at least this fresh".</p>
${c.table(['', 'Value'], [
  ['Tuples', '~80 B rows, ~8 TB raw (+ replicas)'],
  ['Check QPS', '3–5 M/s, ~95 % served from cache'],
  ['Write QPS (shares, unshares, moves)', '~20 K/s'],
  ['Freshness default', 'snapshot ~1–10 s old (cache-friendly); zookie when content is ACL-sensitive'],
  ['Data residency', 'tuples for EU docs live in EU Spanner configs (same <code>home_region</code> as the doc)'],
])}` },
])}`;
  }

  function htmlZanzibar() {
    return `
<h2>4. Zanzibar: relation tuples, check & expand</h2>
<p>Google's authz system (Zanzibar, USENIX ATC 2019) stores <b>who-relates-to-what</b> as tuples and evaluates permissions with <b>userset rewrite rules</b>. Docs, Drive, Calendar, YouTube and Cloud share it.</p>
${c.steps([
  { title: 'Tuple', html: '<code>object#relation@subject</code> — e.g. <code>doc:roadmap#editor@user:bob</code>, or a <b>userset</b> subject <code>folder:plans#viewer@group:eng#member</code>.' },
  { title: 'Rewrite rules (namespace config)', html: '<code>viewer = this ∪ commenter ∪ parent→viewer</code>. "computed_userset" = role implication; "tuple_to_userset" = follow an edge (parent folder) and ask there.' },
  { title: 'Check', html: 'Depth-first union evaluation; branches fan out <b>in parallel</b> and the first <code>true</code> wins (short-circuit). Every read is at one <b>snapshot timestamp</b>.' },
  { title: 'Expand', html: 'Returns the userset <i>tree</i> (who has access and why) — used by the share dialog, audits and search ACL indexing.' },
  { title: 'Cache + dedupe', html: 'Results cached by <code>(check, snapshot)</code>; concurrent identical checks collapsed; hot objects get extra replicas of their cache entries.' },
])}
<div class="grid-2">
${c.code(CODE.nsConfig, { lang: 'text', title: 'namespace config (Zanzibar paper style)' })}
${c.code(CODE.spicedb, { lang: 'text', title: 'same model in SpiceDB schema' })}
</div>
${c.lab('Zanzibar playground — tuples, check, expand, cache', 'Pick a user, a relation and a doc, press <b>Check</b> and watch the evaluation tree grow in the order Zanzibar walks it (green = true path, red = false, dashed = short-circuited, blue = cache hit). Delete a tuple (×) or add one, then check again. Press <b>Check</b> twice to see the cache; <b>Expand</b> shows everyone who has the relation.', `
<div class="controls" style="margin-top:0">
  <label>check( <select id="ps-user"></select></label>
  <label><select id="ps-rel"><option>viewer</option><option>commenter</option><option selected>editor</option><option>owner</option></select></label>
  <label><select id="ps-obj"><option>doc:roadmap</option><option>doc:budget</option><option>doc:launch</option><option>folder:eng-plans</option></select> )</label>
  <button class="btn btn-primary btn-sm" id="ps-check">Check</button>
  <button class="btn btn-sm" id="ps-expand">Expand</button>
  <label><input type="checkbox" id="ps-cache" checked> cache</label>
  <button class="btn btn-xs btn-ghost" id="ps-clear">clear cache</button>
</div>
<div class="ps-row"><span id="ps-verdict" class="ps-verdict neutral">—</span><span class="small muted" id="ps-why"></span></div>
${c.stats([
  { label: 'tuple reads', value: '0', id: 'ps-st-reads' },
  { label: 'cache hits / misses', value: '0 / 0', id: 'ps-st-cache' },
  { label: 'critical-path latency', value: '0 ms', id: 'ps-st-lat' },
  { label: 'tree depth', value: '0', id: 'ps-st-depth' },
])}
<div class="ps-split">
  <div>
    <div class="small muted">Relation tuples <span class="mono" id="ps-snap">snapshot ts=1</span></div>
    <div class="ps-tuples" id="ps-tuples"></div>
    <div class="ps-row">
      <input type="text" id="ps-add-o" value="group:eng" size="10" aria-label="object">
      <select id="ps-add-r" aria-label="relation"><option>member</option><option>owner</option><option>editor</option><option>commenter</option><option>viewer</option><option>parent</option></select>
      <input type="text" id="ps-add-s" value="user:zoe" size="10" aria-label="subject">
      <button class="btn btn-sm" id="ps-add">+ tuple</button>
    </div>
    <div class="ps-row">
      <button class="btn btn-xs btn-ghost" id="ps-pre-nest">nest group</button>
      <button class="btn btn-xs btn-ghost" id="ps-pre-rmdave">remove dave from eng</button>
      <button class="btn btn-xs btn-ghost" id="ps-pre-cycle">create a cycle</button>
      <button class="btn btn-xs btn-ghost" id="ps-pre-reset">reset</button>
    </div>
  </div>
  <div style="min-width:0">
    <div class="ps-legend" style="margin-top:0"><span><i style="border-color:#22c55e"></i>true</span><span><i style="border-color:#ef4444"></i>false</span><span><i style="border-color:#60a5fa"></i>cache hit</span><span><i style="border-color:#475569;border-style:dashed"></i>short-circuited</span><span><i style="border-color:#a78bfa;border-radius:8px"></i>rewrite op</span><span class="dim">empty branches folded</span></div>
    <div class="ps-treebox" id="ps-tree"><div class="muted small" style="padding:30px">Press <b>Check</b>.</div></div>
  </div>
</div>
<div id="ps-log"></div>`)}
${c.callout('tip', 'What to notice in the lab', `
<ul style="margin:4px 0">
<li><b>bob edit roadmap</b> → 1 read, done: direct tuple. <b>erin view roadmap</b> → walks commenter → editor → owner, then the parent folder, then group eng → nested group eng-sre. Depth 7, ~10 reads.</li>
<li>Second identical check → one blue node: cache hit at the same snapshot. Add any tuple → new snapshot → cache misses again (that is why Zanzibar <b>quantizes</b> snapshots, e.g. to 1–10 s, so many checks share one).</li>
<li>Press <b>remove dave from eng</b>, then check <b>dave viewer roadmap</b>: false — his only path was the group. Frank still gets <i>commenter</i> through <code>domain:acme.com#member</code>. The graph is the truth, not intuition.</li>
</ul>`)}
${c.code(CODE.goCheck, { lang: 'go', title: 'check with parallel union, short-circuit, cache & singleflight' })}
${c.table(['Zanzibar trick', 'Problem it solves', 'Effect'], [
  ['Snapshot quantization', 'every new timestamp = cold cache', 'cache hit rate ~10 % → ~90 %+'],
  ['Request dedupe (lock table / singleflight)', '10 K viewers open a hot doc at once', '1 evaluation instead of 10 K'],
  ['Leopard index (flattened groups)', 'deep nested groups → 10+ sequential reads', 'one set-intersection lookup'],
  ['Hedged requests', 'p99 tail on one slow Spanner replica', 'send a 2nd read after p95 delay'],
  ['Hot-spot caching by object', '"all-company" group in millions of checks', 'replicate those cache entries'],
])}`;
  }

  function htmlConsistency() {
    return `
<h2>5. Consistency: the new-enemy problem and zookies</h2>
<p>Fast checks read a <b>slightly old snapshot</b> (local replica, cache). That is fine for "may Bob read the doc he has read for months?". It is <b>not</b> fine right after someone removed Bob.</p>
${c.table(['Variant', 'Sequence', 'What goes wrong', 'Fix'], [
  ['A · ACL vs content', 'Alice removes Bob (t₁) → Alice adds a secret paragraph (t₂)', 'Bob\'s check runs at a snapshot &lt; t₁ → sees the secret', '<b>zookie</b>: the content write records the ACL snapshot; checks for that content must be ≥ it'],
  ['B · two ACL writes', 'Alice removes Bob from folder (t₁) → Charlie moves a secret doc into the folder (t₂)', 'a store that is not externally consistent may expose the move without the removal', '<b>externally consistent snapshots</b> (Spanner TrueTime commit order)'],
])}
${c.diagram(`Alice           ACL store (leader)      replica / cache           Bob's client
  │ remove Bob ───▶  commit t1=1000
  │ (ack)  ◀──────
  │ add SECRET ─────────────────────────── doc op rev 812 ──────────▶ server pushes op?
  │                                                              check(bob, view) at snapshot S
  │                                           S = now − staleness
  │                       S < t1  ⇒  still sees Bob as editor  ⇒  SECRET delivered   ❌ new enemy
  │
  │ with zookie: op rev 812 stores z = t2 (≥ t1);  check(bob, view, at_least=z)
  │      replica behind z? → wait for it or read at leader (+5–10 ms)   ⇒  denied ✅`, 'New-enemy problem: a stale "yes" applied to content created after the revocation.')}
${c.lab('New-enemy simulator — stale checks with and without zookies', 'Set how stale a replica/cache read can be and how quickly Alice adds the secret after removing Bob. <b>Run once</b> animates one timeline; <b>Run 2,000 trials</b> measures the leak rate. Then turn on <b>zookies</b> (variant A) or <b>consistent snapshots</b> (variant B).', `
<div class="controls">
  <label>variant <select id="ps-ne-variant"><option value="A">A · remove Bob → add secret</option><option value="B">B · unshare folder → move doc in</option></select></label>
  <label>max staleness <input type="range" id="ps-ne-stale" min="0" max="10000" step="250" value="5000"> <span class="control-val" id="ps-ne-stale-v">5 s</span></label>
  <label>gap t₁→t₂ <input type="range" id="ps-ne-gap" min="50" max="8000" step="50" value="800"> <span class="control-val" id="ps-ne-gap-v">800 ms</span></label>
  <label><input type="checkbox" id="ps-ne-zk"> zookies</label>
  <label><input type="checkbox" id="ps-ne-cons"> externally consistent snapshots</label>
  <button class="btn btn-primary btn-sm" id="ps-ne-run">Run once</button>
  <button class="btn btn-sm" id="ps-ne-trials">Run 2,000 trials</button>
</div>
<div class="ps-svgwrap" id="ps-ne-svg"></div>
<div class="ps-row"><span id="ps-ne-verdict" class="ps-verdict neutral">—</span><span class="small" id="ps-ne-why"></span></div>
${c.stats([
  { label: 'leak rate (trials)', value: '—', id: 'ps-ne-st-leak' },
  { label: 'checks needing a fresher read', value: '—', id: 'ps-ne-st-fresh' },
  { label: 'added p50 / p99 latency', value: '—', id: 'ps-ne-st-lat' },
])}`)}
${c.callout('key', 'Zookie, precisely', `A <b>zookie</b> is an opaque token encoding a Spanner timestamp. The flow: (1) when content changes, the doc service calls <code>Content-change check</code> and gets back a zookie (the ACL snapshot it was evaluated at), (2) stores the zookie with the content version (e.g. on the op/revision or snapshot row), (3) later checks for that content pass <code>at_least_as_fresh = zookie</code>. Zanzibar may then pick <i>any</i> snapshot ≥ zookie — usually a quantized one that is still cached. Freshness is paid <b>only when it matters</b>.`)}
${c.table(['Consistency option', 'Cost', 'Use for'], [
  ['minimize_latency (any recent snapshot, ~1–10 s)', 'cheapest, cache-friendly', 'listing, search filtering, badges'],
  ['at_least_as_fresh(zookie)', 'occasional leader / wait', 'serving content changed after an ACL change; revocation re-checks'],
  ['fully_consistent (latest)', 'leader read, no cache', 'the share dialog itself, ownership transfer, audits'],
])}`;
  }

  function htmlEnforce() {
    return `
<h2>6. Enforcement on every path</h2>
<p>Authorization is not one gate; it is <b>seven gates</b> that must agree. Most leaks are a path someone forgot.</p>
${c.table(['Path', 'When checked', 'How (S4/S5)', 'Classic bug'], [
  ['<code>GET /docs/:id</code> + snapshot', 'every request', 'authz check (cached, zookie if doc is ACL-sensitive)', 'metadata (title) served without check'],
  ['WebSocket <code>open</code>', 'join', 'fresh check → role pinned on the connection', 'gateway authenticates but never authorizes'],
  ['Each <code>op</code> message', 'every message', 'local gate: <code>allowed(conn.role, op.kind)</code>', 'commenter crafts an edit op via devtools'],
  ['<code>resync</code> / reconnect', 'every reconnect', 'fresh check — reconnect is a new open', 'offline queue replayed after removal'],
  ['Search & lists', 'query time', 'ACL-filtered index + post-filter check of top K', 'title leaks in suggestions'],
  ['Images / blobs', 'URL minting', 'signed URL, TTL ~5–15 min, scoped to doc', 'URL in a pasted email works forever'],
  ['Exports, email, notifications', 'job time (async!)', 'check recipient at send time, not enqueue time', 'digest mails content to a removed user'],
])}
${c.code(`// gate ops locally on the doc session server — zero RPCs on the hot path
const ALLOWED = {
  owner:     new Set(['edit', 'format', 'comment', 'suggest', 'resolve', 'accept']),
  editor:    new Set(['edit', 'format', 'comment', 'suggest', 'resolve', 'accept']),
  commenter: new Set(['comment', 'suggest']),          // suggestions are ops, but tagged
  viewer:    new Set([]),
};
function onOpMessage(conn, msg) {
  const kind = classify(msg.op);                       // derived from the op itself, never trusted from the client
  if (!ALLOWED[conn.role].has(kind)) {
    metrics.inc('op_rejected_forbidden', { role: conn.role, kind });
    return conn.send({ type: 'error', code: 'FORBIDDEN', client_seq: msg.client_seq });
  }
  session.submit(conn, msg);                           // OT transform → assign rev → durable write → ack
}`, { lang: 'js', title: 'per-op role gate' })}
${c.callout('warn', 'Classify the op on the server', 'A suggestion is an insert with a <code>suggest</code> attribute. If the server trusts a <code>kind</code> field sent by the client, a commenter can send <code>{kind:"suggest", op:[insert without the attribute]}</code> and edit the doc. Derive the kind from the op content.')}`;
  }

  function htmlRevoke() {
    return `
<h2>7. Revoking live sessions</h2>
<p>Bob has had the doc open for 3 hours. Alice removes him. His socket is still connected, his role is pinned on the connection, and his bot-like typing keeps sending ops. <b>How long until the server stops accepting them?</b> That window is the metric.</p>
${c.steps([
  { title: 'ACL write', html: 'Share service writes the tuple delete to Zanzibar (Spanner commit ts = zookie) and an <code>acl-changes</code> event via the outbox (key <code>doc_id</code>).' },
  { title: 'Route', html: 'A small <b>revocation router</b> consumes <code>acl-changes</code>, looks up <code>doc_routes(doc_id) → session server, epoch</code> and sends an RPC. (Kafka partitions ≠ doc ownership, so don\'t make session servers consume the topic directly.)' },
  { title: 'Re-check', html: 'The session server re-checks every connection on that doc with <code>at_least_as_fresh(zookie)</code>.' },
  { title: 'Enforce', html: 'Removed → drop its in-flight ops, send <code>ACCESS_REVOKED</code>, close with <code>4403</code>. Downgraded → change the server-side gate <i>first</i>, then tell the client to go read-only.' },
  { title: 'Safety nets', html: 'Periodic re-validation (every ~5 min), fresh check on every reconnect/resync, and short TTL on signed blob URLs.' },
])}
${c.lab('Live revocation — remove a user while the doc is open', 'Bob and Carol are typing (editors), Dan is a viewer. Choose an enforcement strategy, then <b>Remove Bob</b> or <b>Downgrade Carol → viewer</b>. Watch the socket close (red) or turn read-only (amber), and count the ops the server accepted <i>after</i> the ACL change. Try <b>Bob goes offline</b> first, remove him, then <b>reconnect</b>.', `
<div class="controls">
  <label>strategy <select id="ps-rv-mode">
    <option value="open">check only at open</option>
    <option value="periodic">periodic re-check</option>
    <option value="push" selected>push: acl-changes → re-check</option>
    <option value="perop">per-op check (cached)</option>
  </select></label>
  <label>re-check period / cache TTL <input type="range" id="ps-rv-period" min="2" max="60" step="1" value="20"> <span class="control-val" id="ps-rv-period-v">20 s</span></label>
  <label>event lag <input type="range" id="ps-rv-lag" min="50" max="5000" step="50" value="400"> <span class="control-val" id="ps-rv-lag-v">400 ms</span></label>
</div>
<div class="ps-row">
  <button class="btn btn-danger btn-sm" id="ps-rv-remove">Remove Bob</button>
  <button class="btn btn-sm" id="ps-rv-down">Downgrade Carol → viewer</button>
  <button class="btn btn-sm btn-ghost" id="ps-rv-offline">Bob goes offline</button>
  <button class="btn btn-sm btn-ghost" id="ps-rv-reconnect">Bob reconnects</button>
  <button class="btn btn-sm btn-ghost" id="ps-rv-reset">Reset</button>
  <span class="small muted">sim clock <b class="mono" id="ps-rv-clock">0.0 s</b> (×2.5)</span>
</div>
<div class="ps-clients" id="ps-rv-clients"></div>
${c.stats([
  { label: 'exposure window (ACL change → enforced)', value: '—', id: 'ps-rv-st-exp' },
  { label: 'ops accepted after revocation', value: '0', id: 'ps-rv-st-leak' },
  { label: 'authz checks issued', value: '0', id: 'ps-rv-st-checks' },
  { label: 'ops rejected (403)', value: '0', id: 'ps-rv-st-rej' },
])}
<div id="ps-rv-log"></div>`)}
${c.table(['Strategy', 'Exposure window', 'Authz load at S5 (15 M op msgs/s)', 'Verdict'], [
  ['Check only at open', 'until the tab closes (hours/days)', '1 M/s (opens)', '❌ never acceptable'],
  ['Periodic re-check every P', '≤ P (avg P/2)', '+ connections / P ≈ 15 M / 300 s = 50 K/s', 'safety net only'],
  ['Push on acl-changes', '≈ event lag (~0.2–2 s)', '+ ACL changes × sessions on doc ≈ tiny', '✅ primary'],
  ['Per-op check (cache TTL T)', '≤ T', '15 M/s lookups (mostly cache)', '💸 expensive, still ≤ T stale'],
])}
${c.code(CODE.javaRevoke, { lang: 'java', title: 'session server: re-check and close / downgrade' })}`;
  }

  function htmlLinks() {
    return `
<h2>8. Link sharing & domain policies</h2>
<p>"General access" is three states — <b>Restricted</b>, <b>acme.com</b>, <b>Anyone with the link</b> — plus a link role. Underneath they are just tuples with special subjects: <code>domain:acme.com#member</code> and <code>user:*</code>. Org policy sits <b>on top</b> and can only take access away.</p>
${c.lab('Link-sharing & domain policy matrix', 'Change the doc\'s general access, the link role and acme.com\'s admin policies. The matrix recomputes every persona\'s effective role and the reason; the box below shows the tuples the share dialog would write.', `
<div class="controls">
  <label>general access <select id="ps-pm-access"><option value="restricted">Restricted</option><option value="domain">acme.com (with link)</option><option value="anyone" selected>Anyone with the link</option></select></label>
  <label>link role <select id="ps-pm-linkrole"><option>viewer</option><option>commenter</option><option>editor</option></select></label>
  <label><input type="checkbox" id="ps-pm-disc"> discoverable in acme.com search</label>
</div>
<div class="controls">
  <b class="small">acme.com admin policy:</b>
  <label><input type="checkbox" id="ps-pm-ext" checked> allow sharing outside acme.com</label>
  <label><input type="checkbox" id="ps-pm-anyone" checked> allow "anyone with the link"</label>
</div>
<div id="ps-pm-out"></div>
<div class="small muted" style="margin-top:8px">tuples written for this doc:</div>
<div class="ps-tuplelist" id="ps-pm-tuples"></div>`)}
${c.code(CODE.pyPolicy, { lang: 'python', title: 'effective access = union of grants, then policy subtracts' })}
${c.details('Link secrecy: resource keys and unguessable ids', `
<p>"Anyone with the link" is only as secret as the URL. Doc ids are ~44 chars of base64 (≥ 256 bits) so they are not enumerable, but links leak through referrers, chat previews, browser sync and search-engine crawls. Mitigations: <code>Referrer-Policy: strict-origin</code>, no indexing (<code>X-Robots-Tag: noindex</code>), an extra <b>resource key</b> required for old links (Google Drive's 2021 security update), audit logs of anonymous opens, and admins can bulk-convert "anyone" links to domain-only.</p>`)}`;
  }

  function htmlScale() {
    return `
<h2>9. Scaling the authz tier: S0 → S5</h2>
${c.table(['Stage', 'Checks/s', 'Where tuples live', 'Freshness', 'Revocation', 'What breaks next'], [
  ['S0', '~1', '<code>documents.owner_id</code>', 'exact', 'n/a', 'no sharing at all'],
  ['S1', '~50', '<code>doc_acl</code> (Postgres)', 'exact (same DB)', 'check on each socket msg is cheap', 'groups/folders = recursive SQL'],
  ['S2', '~3 K', '<code>doc_acl</code> + group cache', 'replica lag ~100 ms (reads on primary for share dialog)', 'collab server polls / in-process event', '"Shared with me" scatter, nested groups'],
  ['S3', '~40 K', 'Zanzibar-style service (sharded tuples)', 'zookies', 'acl-changes → router → collab server', 'hot groups, deep graphs, cache cold on writes'],
  ['S4', '~300 K–1 M', '+ Leopard group index, check cache', 'quantized snapshots + zookies', 'doc_routes lookup + RPC', 'global latency, region failure'],
  ['S5', '3–5 M', 'Spanner (global) tuples, regional caches', 'TrueTime-ordered, zookies', 'same, per home region', '—'],
])}
${c.callout('info', 'Fail closed — but degrade smartly', 'If the authz service is unreachable, new opens fail closed (show "can\'t verify access, retrying"). Already-open sessions keep their pinned role for a bounded grace period (e.g. 5 min) instead of kicking 15 M editors off — and the authz tier itself is replicated per region so this is rare.')}`;
  }

  function htmlInterview() {
    return `
<h2>10. Interview deep dive: "Design sharing for Docs"</h2>
${c.dialogue([
  { who: 'i', text: 'Users share docs with people, groups, their whole company, or anyone with a link. Design the permission system.' },
  { who: 'c', text: 'Let me size it. At S5 we have 1 M doc opens/s, each needs at least one check; search filtering, comments and blob URLs push it to ~3–5 M checks/s with a ~10 ms budget. ~20 B docs × ~4 grants ≈ 80 B tuples. ACL writes are rare, ~20 K/s. So: read-heavy graph evaluation with strict freshness after writes.' },
  { who: 'i', text: 'Why not just a doc_acl table sharded with the doc?' },
  { who: 'bad', text: 'That works — put the ACL in the doc row as a JSON list and check it in the app.' },
  { who: 'note', text: 'Misses groups, folders and the second access pattern. A JSON list can\'t answer "which docs can Bob see" and can\'t expand nested groups.' },
  { who: 'good', text: 'Up to S2 a doc_acl table next to documents is exactly right — one index scan per check. It breaks on three things: inheritance (folders, shared drives) turns checks into recursive queries; nested groups; and the reverse index for "Shared with me" which, once documents are sharded by doc_id, becomes a 64-shard scatter. At S3 I extract an authz service with relation tuples and rewrite rules — Zanzibar-style — and keep user_docs as an async, user-sharded projection for listings.' },
  { who: 'i', text: 'Your authz service reads from replicas and caches. Alice removes Bob, then pastes in salary numbers. Bob\'s client fetches the new op 200 ms later. What does he see?' },
  { who: 'c', text: 'That is the new-enemy problem. If his check reads a snapshot older than the removal, he sees the salaries. Fix: the content write obtains a zookie — the ACL snapshot timestamp it was checked at, which is after the removal — and stores it with the revision. Any check that gates that content must be at least as fresh as the zookie. Zanzibar can still pick a cached, quantized snapshot if one is fresh enough, so we only pay for freshness when an ACL just changed.' },
  { who: 'i', text: 'And ops? 15 M op messages per second. Do you call authz per op?' },
  { who: 'c', text: 'No. The role is checked fresh at socket join and pinned on the connection; each op is gated locally by role and op kind, which the server derives from the op. When the ACL changes, an acl-changes event goes through a router that looks up doc_routes and tells the owning session server to re-check that doc\'s connections with the zookie. Removed sockets get 4403 and their in-flight ops are dropped; downgrades flip the server gate first. Periodic re-validation every few minutes and re-check on every reconnect are the safety nets.' },
  { who: 'i', text: 'The event pipeline is down for 20 minutes. Now what?' },
  { who: 'c', text: 'The exposure window becomes the periodic re-check interval, ~5 min. For enterprise "remove employee" flows we also have a direct path: identity offboarding revokes sessions at the gateway by user id, independent of per-doc events. I\'d alert on acl-changes consumer lag with an SLO like p99 < 5 s.' },
  { who: 'i', text: 'A 300 K-member all-company group is on a million docs. Every check walks it?' },
  { who: 'c', text: 'Group membership is the hot, deep part of the graph. I\'d maintain a Leopard-style flattened index — user → all transitive groups — updated incrementally from group changes, so "is erin in eng" is a set lookup. Plus check-result caching per snapshot, request coalescing for hot objects, and quantized snapshots so 10 K viewers of a hot doc share one evaluation.' },
  { who: 'i', text: 'Authz is down. Fail open or closed?' },
  { who: 'bad', text: 'Fail open for availability — 99.99 % matters more.' },
  { who: 'good', text: 'Closed for new access decisions — a leak is unrecoverable, an outage is not. But already-open sessions keep their pinned role for a bounded grace window, so editing continues. And the authz tier is regional with its own SLO higher than Docs\' own.' },
], 'Mock interview — permissions & sharing')}`;
  }

  function htmlScenarios() {
    return `
<h2>11. Failure scenarios</h2>
${c.scenario({
  title: 'New-enemy leak: salary table visible to a removed user',
  severity: 'critical',
  context: 'S4, checks served from a regional cache with 10 s snapshot quantization, no zookies on content.',
  symptoms: ['Audit log shows Bob opened the doc and received rev 9 120–9 130 after his removal', 'Only reproducible within ~10 s of an unshare', 'No errors anywhere'],
  rootCause: 'Content changes are delivered after a check evaluated at a snapshot older than the ACL write. Snapshot staleness (cache, replica lag, quantization) > gap between unshare and new content.',
  impact: 'Confidential data exposure; legal / compliance incident even if only one user saw it.',
  solutions: [
    { name: 'Zookies on content', how: 'Every revision (or snapshot) stores the zookie from its content-change check; the session server re-checks with at_least_as_fresh(zookie) before pushing ops after an ACL change.', pros: ['Pays freshness only when needed', 'Keeps 90 %+ cache hit rate'], cons: ['Plumbing: zookie must flow through op log, caches, APIs'], when: 'Always — this is the Zanzibar design.' },
    { name: 'Synchronous revocation barrier', how: 'Unshare returns only after the owning session server acknowledged the re-check (RPC with timeout).', pros: ['Simple mental model for the user who unshared'], cons: ['Unshare latency depends on session tier', 'Still needs zookies for caches elsewhere'], when: 'For the active doc session path on top of zookies.' },
    { name: 'Disable caching for ACL', how: 'Always read latest from the leader.', pros: ['Correct'], cons: ['10–50× authz cost, cross-region latency'], when: 'Never at scale.' },
  ],
  takeaway: 'Staleness is fine for reads that were already allowed; it is never fine for content created after a revocation. Zookies encode "after this ACL change".',
})}
${c.scenario({
  title: 'Removed contractor keeps editing for 6 hours',
  severity: 'high',
  context: 'S3. Role checked at socket open; acl-changes consumed by session servers directly from Kafka.',
  symptoms: ['Ops in the op log authored by a user not in the ACL', 'Kafka consumer group lag spike on acl-changes during a deploy', 'Client tab open since morning'],
  rootCause: 'Session servers consumed acl-changes partitions that did not map to the docs they own; during a rebalance, events for the doc were processed by a server that didn\'t host it and were dropped. No periodic re-validation existed.',
  impact: 'Unauthorized writes; trust & audit failure; ops must be reviewed/reverted.',
  solutions: [
    { name: 'Router + doc_routes', how: 'Dedicated revocation router consumes the topic and RPCs the current owner (by doc_routes epoch); retries until acked or owner changes.', pros: ['Events reach the right server'], cons: ['One more component'], when: 'S3+' },
    { name: 'Periodic re-validation', how: 'Every connection re-checks every 5 min, jittered.', pros: ['Bounds exposure when events are lost'], cons: ['~50 K checks/s at S5'], when: 'Always, as a safety net.' },
    { name: 'Re-check on ownership move', how: 'When a doc moves to a new session server (new epoch), every reconnecting socket gets a fresh check.', pros: ['Failover never resurrects stale roles'], cons: ['Burst of checks on failover'], when: 'Always.' },
  ],
  takeaway: 'Revocation needs a primary path (push) and a bound (periodic). Measure the exposure window as an SLO.',
})}
${c.scenario({
  title: 'All-company group makes the check tier melt',
  severity: 'high',
  context: 'A 300 K-member group "everyone@acme" nested 6 levels deep gets added to 2 M docs during a reorg.',
  symptoms: ['Authz p99 from 8 ms → 400 ms', 'Doc open p99 > 3 s', 'Spanner hot-spot on the group\'s tuple range'],
  rootCause: 'Every check on those docs walks the same nested group chain; each level is a sequential read; the hot range lives on one split; each tuple write also invalidates cached results.',
  impact: 'Slow opens company-wide; timeouts → fail-closed → users locked out.',
  solutions: [
    { name: 'Leopard-style flattened group index', how: 'Maintain user → transitive groups incrementally; membership check becomes one lookup.', pros: ['O(1) depth'], cons: ['Write amplification when big groups change'], when: 'Once nested groups are common (S4).' },
    { name: 'Hot-object cache replication + request coalescing', how: 'Detect hot keys; replicate cache entries; singleflight identical checks.', pros: ['Kills thundering herds'], cons: ['Memory'], when: 'S4+' },
    { name: 'Snapshot quantization', how: 'Evaluate at timestamps rounded to 1–10 s so checks share cache entries.', pros: ['Massive hit rate gain'], cons: ['Needs zookies for correctness after writes'], when: 'Always with Zanzibar.' },
  ],
  takeaway: 'The graph\'s hot spots are groups, not docs. Precompute the group closure.',
})}
${c.scenario({
  title: 'Signed image URL outlives the share',
  severity: 'medium',
  context: 'Images are served from object storage via signed URLs with a 7-day TTL for CDN cacheability.',
  symptoms: ['Removed user still loads diagrams from a bookmarked export', 'URLs found in a public chat'],
  rootCause: 'Authorization was evaluated once when the URL was minted; the URL itself is a bearer token.',
  impact: 'Partial content exposure (images, often screenshots of sensitive data).',
  solutions: [
    { name: 'Short TTL (5–15 min) + re-mint on open', how: 'Client asks for fresh URLs through an authorized API.', pros: ['Bounded exposure'], cons: ['More mint calls; lower CDN hit rate for private content'], when: 'Default.' },
    { name: 'Authorizing image proxy', how: 'Image requests go through a proxy that checks access (cached) and streams from storage.', pros: ['Immediate revocation'], cons: ['Proxy cost, latency'], when: 'Enterprise / sensitive docs.' },
  ],
  takeaway: 'Every bearer token is a cached authz decision. Give it a TTL you can defend.',
})}`;
  }

  function htmlHard() {
    return `
<h2>12. Hard follow-up questions</h2>
${c.details('How does "Shared with me" work at 1 B users when grants go to groups and domains?', `
<p>Direct user grants are projected into <code>user_docs</code> (sharded by <code>user_id</code>) from <code>acl-changes</code>. Group grants are <b>not</b> fanned out to 300 K members at write time (write storm, staleness on membership change); instead the list query unions the user's direct rows with a per-group listing (<code>group_docs</code>) for the user's groups (from the flattened index), merged by recency. Domain/"anyone" links never appear in "Shared with me" until the user actually opens the doc (then it's in Recent). Every listed row is still checked (cached) before rendering because projections lag.</p>`)}
${c.details('Where exactly does the zookie get stored for a doc?', `
<p>On the revision/op-log side: the session server performs a content-change check when an ACL-sensitive moment happens (first op after an ACL change, or periodically) and writes the returned zookie into the <code>{doc_id}#head</code> row next to <code>head_rev</code>. Snapshots carry it too. Any reader that serves content at or after that revision passes the zookie on its check. Cheap: one extra column, updated rarely.</p>`)}
${c.details('A commenter is offline for 2 days, gets removed, then comes back with 40 queued suggestion ops.', `
<p>Reconnect = new open = fresh check → NONE → the server rejects the replay with <code>ACCESS_REVOKED</code> and accepts nothing. The client keeps the local text (it's the user's own work) and offers to copy it out; it must <b>not</b> keep showing other people's newer content it never received. Downgrade case (editor → commenter): the client's queued edits are rejected; a nice UX converts them into suggestions — they become new ops, re-checked as such.</p>`)}
${c.details('Why does Zanzibar use union-only rewrites (mostly) instead of deny rules?', `
<p>Monotonicity: with only unions, adding a tuple can only grant, so a cached <i>true</i> stays true until a delete, and evaluation can short-circuit on the first true branch. Exclusion (<code>A − B</code>) exists but forces evaluating both sides. Org policies are applied <b>outside</b> the graph as filters (block external) to keep the graph monotone.</p>`)}
${c.details('How do you make ownership transfer and "only owners can share" safe under concurrency?', `
<p>Those are rare, high-value writes: run them as Spanner read-write transactions on the tuples (read current owner at latest, write new owner + demote old to editor atomically), and evaluate "may this user change sharing?" with <code>fully_consistent</code>. Never use cached checks for the share dialog's own permission.</p>`)}
${c.details('Data residency: an EU doc shared with a US user. Where is the check evaluated?', `
<p>Tuples for EU-resident docs live in an EU Spanner config; the US user's check is routed to the doc's home region authz (≈ +80–100 ms RTT on open only, cached afterwards per snapshot). Group membership of the US user is global identity data and can be read locally. Op traffic already goes to the EU home region (see <a href="#/multi-region-consistency">Multi-region</a>).</p>`)}`;
  }

  function htmlQuiz() {
    return `
${c.quiz([
  { q: 'At S5 the doc session server receives 15 M op msgs/s. How should each op be authorized?', options: ['Call Zanzibar per op with fully_consistent', 'Gate locally against the role pinned at join; re-check on acl-changes and periodically', 'Trust the client UI to hide the edit button', 'Check only at doc open'], answer: 1, explain: 'Pinned role + local gate costs nanoseconds; push re-checks bound the exposure window; periodic re-validation is the safety net.' },
  { q: 'What is the new-enemy problem?', options: ['A new user gets access too slowly', 'A stale ACL snapshot lets a removed user see content created after the removal', 'Two owners transfer ownership at once', 'A group cycle causes infinite recursion'], answer: 1, explain: 'Ignoring the order of ACL change vs content change exposes new content to the "new enemy".' },
  { q: 'What does a zookie encode?', options: ['A session cookie', 'An ACL snapshot timestamp that a later check must be at least as fresh as', 'The owner epoch', 'A signed blob URL'], answer: 1, explain: 'It is an opaque, encoded Spanner timestamp; checks with at_least_as_fresh(zookie) may still use any cached snapshot newer than it.' },
  { q: 'Why does Zanzibar quantize snapshot timestamps?', options: ['To save disk', 'So many checks share the same snapshot and hit the same cache entries', 'TrueTime requires it', 'To avoid cycles'], answer: 1, explain: 'Each unique timestamp is a distinct cache key; rounding to 1–10 s raises hit rates dramatically.' },
  { q: 'Org policy "block external sharing" should be implemented as…', options: ['A deny tuple per external user', 'A filter applied after graph evaluation (can only remove access)', 'Deleting all link tuples', 'A client-side check'], answer: 1, explain: 'Keeping the graph monotone (unions) keeps caching and short-circuiting valid; policies subtract outside it.' },
  { q: 'Why should session servers not consume acl-changes Kafka partitions directly?', options: ['Kafka is too slow', 'Partition assignment does not match doc ownership, so events land on servers that do not host the doc', 'Events are too large', 'Kafka cannot key by doc_id'], answer: 1, explain: 'Use a router that looks up doc_routes and RPCs the current owner.' },
  { q: 'Authz service is down. Best behaviour?', options: ['Fail open everywhere', 'Fail closed everywhere and kick all sessions', 'Fail closed for new access decisions, keep already-open sessions on pinned roles for a bounded grace window', 'Retry forever'], answer: 2, explain: 'Leaks are irreversible; availability for existing sessions is preserved with a bound.' },
  { q: 'Which structure makes nested group membership checks O(1)?', options: ['Recursive CTE', 'Leopard-style flattened user → transitive groups index', 'Bloom filter per doc', 'Bigger cache TTL'], answer: 1, explain: 'Precomputed closure turns a deep walk into one lookup, at the cost of write amplification on group changes.' },
])}

${c.takeaways([
  'Access is a <b>graph</b> (users, groups, domains, folders, links); effective role = max over all paths. Keep it monotone; policies subtract outside the graph.',
  '<b>S0–S2</b>: <code>doc_acl</code> next to the doc. <b>S3</b>: Zanzibar-style tuples + check/expand + <code>user_docs</code> projection. <b>S4</b>: check cache, Leopard group index, <code>doc_routes</code>. <b>S5</b>: tuples in Spanner, regional caches.',
  'Stale checks are fine for old content, fatal for content created after a revocation: <b>zookies</b> (at-least-as-fresh) + externally consistent snapshots.',
  'Ops are gated <b>locally</b> by the role pinned at join; the server classifies op kinds itself.',
  'Live revocation = push (<code>acl-changes</code> → router → owning session server → 4403 / downgrade) + periodic re-validation + re-check on reconnect. Track the <b>exposure window</b> as an SLO.',
  'Bearer tokens (signed URLs, links) are cached authz decisions — short TTLs, resource keys, noindex.',
  'Fail closed for new decisions, bounded grace for open sessions.',
])}`;
  }

  // ======================= REGISTER =======================
  CA.register({
    id: 'permissions-sharing',
    section: 'platform',
    order: 140,
    title: 'Permissions & Sharing (Zanzibar)',
    level: 'Expert',
    minutes: 45,
    labs: 4,
    tags: ['acl', 'zanzibar', 'zookie', 'new-enemy', 'revocation', 'link-sharing', 'authz'],
    summary: 'From an owner_id column to a Zanzibar-style authz graph: relation tuples, check/expand, zookies vs the new-enemy problem, enforcing on every op and socket, revoking live sessions, and link/domain policies.',
    render(root, ctx) {
      root.innerHTML = htmlStyle() + htmlIntro() + htmlDb() + htmlZanzibar() + htmlConsistency() + htmlEnforce() +
        htmlRevoke() + htmlLinks() + htmlScale() + htmlInterview() + htmlScenarios() + htmlHard() + htmlQuiz();
      const $ = (s) => root.querySelector(s);
      const setStat = (id, v, tone) => {
        const el = $('#' + id); if (!el) return;
        el.querySelector('.stat-value').innerHTML = v;
        el.classList.remove('stat-good', 'stat-bad', 'stat-warn');
        if (tone) el.classList.add('stat-' + tone);
      };

      // ---------------- Lab 1: Zanzibar playground ----------------
      const S = { tuples: seedTuples(), cache: new Map(), cacheOn: true, snap: 1, reads: 0, hits: 0, misses: 0 };
      const zlog = sim.logger($('#ps-log'), { max: 80 });
      $('#ps-log').style.height = '120px';
      let lastAdded = -1;
      const USERS0 = ['user:alice', 'user:bob', 'user:carol', 'user:dave', 'user:erin', 'user:frank', 'user:gina', 'user:zoe'];
      function refreshUsers() {
        const sel = $('#ps-user'); const cur = sel.value || 'user:bob';
        const set = new Set(USERS0);
        S.tuples.forEach((t) => { if (/^user:[a-z]/.test(t.s)) set.add(t.s); });
        sel.innerHTML = [...set].map((u) => `<option ${u === cur ? 'selected' : ''}>${u}</option>`).join('');
      }
      function renderTuples() {
        $('#ps-tuples').innerHTML = S.tuples.map((t, i) =>
          `<div class="ps-tuple ${i === lastAdded ? 'new' : ''}"><span><span class="o">${c.esc(t.o)}</span>#<span class="r">${c.esc(t.r)}</span>@<span class="s">${c.esc(t.s)}</span></span><button data-i="${i}" title="delete tuple">×</button></div>`).join('');
        $('#ps-snap').textContent = 'snapshot ts=' + S.snap + ' · ' + S.tuples.length + ' tuples';
        refreshUsers();
      }
      function write(desc) { S.snap++; zlog.log(`write → new snapshot ts=${S.snap}: ${c.esc(desc)} <span class="dim">(older cache entries no longer match)</span>`, 'db'); renderTuples(); }
      $('#ps-tuples').addEventListener('click', (e) => {
        const b = e.target.closest('button[data-i]'); if (!b) return;
        const t = S.tuples.splice(+b.dataset.i, 1)[0]; lastAdded = -1;
        write('DELETE ' + t.o + '#' + t.r + '@' + t.s);
      });
      function addTuple(o, r, s) {
        if (S.tuples.some((t) => t.o === o && t.r === r && t.s === s)) { zlog.log('tuple already exists', 'warn'); return; }
        S.tuples.push({ o, r, s }); lastAdded = S.tuples.length - 1; write('INSERT ' + o + '#' + r + '@' + s);
      }
      $('#ps-add').addEventListener('click', () => {
        const o = $('#ps-add-o').value.trim(), r = $('#ps-add-r').value, s = $('#ps-add-s').value.trim();
        if (!/^[a-z]+:[\w.@-]+$/.test(o) || !/^[a-z]+:[\w.@*-]+(#[a-z]+)?$/.test(s)) { zlog.log('format: object = type:id, subject = user:x or group:g#member', 'err'); return; }
        addTuple(o, r, s);
      });
      $('#ps-pre-nest').addEventListener('click', () => {
        addTuple('group:eng-sre', 'member', 'group:oncall#member'); addTuple('group:oncall', 'member', 'user:zoe');
        $('#ps-user').value = 'user:zoe'; $('#ps-rel').value = 'viewer'; $('#ps-obj').value = 'doc:roadmap';
      });
      $('#ps-pre-rmdave').addEventListener('click', () => {
        const i = S.tuples.findIndex((t) => t.o === 'group:eng' && t.s === 'user:dave');
        if (i < 0) { zlog.log('dave is not in group:eng', 'warn'); return; }
        S.tuples.splice(i, 1); lastAdded = -1; write('DELETE group:eng#member@user:dave');
        $('#ps-user').value = 'user:dave'; $('#ps-rel').value = 'viewer'; $('#ps-obj').value = 'doc:roadmap';
      });
      $('#ps-pre-cycle').addEventListener('click', () => { addTuple('group:eng-sre', 'member', 'group:eng#member'); $('#ps-user').value = 'user:zoe'; $('#ps-rel').value = 'viewer'; });
      $('#ps-pre-reset').addEventListener('click', () => { S.tuples = seedTuples(); S.cache.clear(); S.snap = 1; lastAdded = -1; renderTuples(); zlog.log('reset to seed tuples', 'info'); });
      $('#ps-cache').addEventListener('change', (e) => { S.cacheOn = e.target.checked; });
      $('#ps-clear').addEventListener('click', () => { S.cache.clear(); zlog.log('check cache cleared', 'info'); });

      function truePath(n, acc) {
        if (n.kind === 'leaf') { acc.push(n.label); return; }
        if (n.kind === 'check') acc.push(n.label + (n.cached ? ' (cached)' : ''));
        if (n.cached) return;
        const k = (n.kids || []).find((x) => x.res && x.kind !== 'skip');
        if (k) truePath(k, acc);
      }
      function runZ(kind) {
        S.reads = 0; S.hits = 0; S.misses = 0;
        const eng = mkEngine(S);
        const u = $('#ps-user').value, r = $('#ps-rel').value, o = $('#ps-obj').value;
        let tree;
        if (kind === 'check') {
          tree = eng.check(o, r, u, 0, new Set());
          const v = $('#ps-verdict');
          v.className = 'ps-verdict ' + (tree.res ? 'yes' : 'no');
          v.textContent = `check(${u}, ${r}, ${o}) = ${tree.res ? 'ALLOW' : 'DENY'}`;
          const acc = []; if (tree.res) truePath(tree, acc);
          $('#ps-why').innerHTML = tree.res ? 'path: <span class="mono">' + c.esc(acc.reverse().join(' → ')) + '</span>' : 'no path from ' + c.esc(u) + ' to ' + c.esc(o + '#' + r);
          zlog.log(`check ${c.esc(o + '#' + r + '@' + u)} → <b>${tree.res ? 'true' : 'false'}</b> · reads=${S.reads} hits=${S.hits} misses=${S.misses} @ts=${S.snap}`, tree.res ? 'ok' : 'miss');
        } else {
          const users = new Set();
          tree = eng.expand(o, r, 0, new Set(), users);
          const v = $('#ps-verdict'); v.className = 'ps-verdict neutral';
          v.textContent = `expand(${o}#${r}) → ${users.size} direct principal(s)`;
          $('#ps-why').innerHTML = '<span class="mono">' + c.esc([...users].join(', ') || '∅') + '</span>';
          zlog.log(`expand ${c.esc(o + '#' + r)} → {${c.esc([...users].join(', '))}} · reads=${S.reads}`, 'info');
        }
        const depthRaw = depthOf(tree), latRaw = latOf(tree);
        fold(tree);
        $('#ps-tree').innerHTML = treeSvg(tree);
        const box = $('#ps-tree'); let tgt = tree;
        while (tgt.kids && tgt.kids.length) { const k = tgt.kids.find((x) => x.res && x.kind !== 'skip'); if (!k) break; tgt = k; }
        box.scrollLeft = Math.max(0, (tgt._x || 0) - box.clientWidth / 2);
        setStat('ps-st-reads', S.reads);
        setStat('ps-st-cache', S.hits + ' / ' + S.misses, S.hits && !S.misses ? 'good' : null);
        setStat('ps-st-lat', kind === 'check' ? latRaw.toFixed(2) + ' ms' : '—');
        setStat('ps-st-depth', depthRaw);
      }
      $('#ps-check').addEventListener('click', () => runZ('check'));
      $('#ps-expand').addEventListener('click', () => runZ('expand'));
      renderTuples();

      // ---------------- Lab 2: New-enemy simulator ----------------
      let neSeed = 7;
      const neCfg = () => ({
        variant: $('#ps-ne-variant').value, stale: +$('#ps-ne-stale').value, gap: +$('#ps-ne-gap').value,
        zk: $('#ps-ne-zk').checked, cons: $('#ps-ne-cons').checked,
      });
      function neCompute(r, cfg) {
        const T1 = 1000, T2 = T1 + cfg.gap, tc = T2 + 60;
        if (cfg.variant === 'A') {
          const s = r() * cfg.stale; let snap = tc - s, fresh = false, extra = 0;
          if (cfg.zk && snap < T2) { fresh = true; extra = 4 + r() * 8 + (r() < 0.03 ? 25 : 0); snap = T2; }
          return { T1, T2, tc, snap, leak: snap < T1, fresh, extra };
        }
        const s1 = r() * cfg.stale, s2 = r() * cfg.stale;
        let a = tc - s1, b = tc - s2, fresh = false, extra = 0;
        if (cfg.cons) { const one = tc - Math.max(s1, s2); a = one; b = one; }
        if (cfg.zk && (a < T2 || b < T2)) { fresh = true; extra = 4 + r() * 8 + (r() < 0.03 ? 25 : 0); a = Math.max(a, T2); b = Math.max(b, T2); }
        return { T1, T2, tc, snapA: a, snapB: b, snap: Math.min(a, b), leak: b >= T2 && a < T1, fresh, extra };
      }
      function neDraw(R, cfg) {
        const W = 920, H = 262, L = 180;
        const tmin = Math.min(0, (cfg.variant === 'A' ? R.snap : Math.min(R.snapA, R.snapB)) - 300), tmax = R.tc + Math.max(600, (R.tc - tmin) * 0.45);
        const X = (t) => L + (t - tmin) / (tmax - tmin) * (W - L - 30);
        const lanes = cfg.variant === 'A' ? ['Alice', 'ACL leader (Spanner)', 'replica / check cache', 'Bob\'s session'] : ['Alice · Charlie', 'shard: folder ACL', 'shard: doc→parent', 'Bob\'s session'];
        const Y = [40, 95, 150, 210];
        let d = 0; const nx = () => `class="ps-fade" style="animation-delay:${(d++) * 260}ms"`;
        let s = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" font-family="ui-monospace,Menlo,monospace" font-size="11">`;
        lanes.forEach((ln, i) => { s += `<line x1="${L - 6}" x2="${W - 20}" y1="${Y[i]}" y2="${Y[i]}" stroke="#22304d"/><text x="8" y="${Y[i] + 4}" fill="#94a3b8" font-size="11.5">${c.esc(ln)}</text>`; });
        const tick = (t, y, col, label, up) => `<g ${nx()}><circle cx="${X(t)}" cy="${y}" r="6" fill="${col}"/><text x="${X(t)}" y="${y + (up ? -11 : 20)}" text-anchor="middle" fill="${col}">${c.esc(label)}</text></g>`;
        const zkTxt = cfg.zk ? ' · zookie z=t₂' : '';
        if (cfg.variant === 'A') {
          s += tick(R.T1, Y[0], '#f87171', 'remove Bob (t₁)', true);
          s += `<g ${nx()}><line x1="${X(R.T1)}" x2="${X(R.T1)}" y1="${Y[0]}" y2="${Y[1]}" stroke="#f87171" stroke-dasharray="3 3"/></g>` + tick(R.T1, Y[1], '#f87171', 'commit t₁', false);
          s += tick(R.T2, Y[0], '#fbbf24', 'add SECRET (t₂)' + zkTxt, true);
          s += `<g ${nx()}><rect x="${X(tmin)}" y="${Y[2] - 7}" width="${Math.max(2, X(R.snap) - X(tmin))}" height="14" rx="4" fill="#1d4ed8" opacity=".55"/><text x="${X(R.snap) + 6}" y="${Y[2] + 4}" fill="#93c5fd">snapshot S${R.fresh ? ' (raised to ≥ z)' : ''}</text></g>`;
        } else {
          s += tick(R.T1, Y[0], '#f87171', 'Alice: unshare folder (t₁)', true);
          s += tick(R.T2, Y[0], '#fbbf24', 'Charlie: move secret in (t₂)', true);
          s += `<g ${nx()}><rect x="${X(tmin)}" y="${Y[1] - 7}" width="${Math.max(2, X(R.snapA) - X(tmin))}" height="14" rx="4" fill="#1d4ed8" opacity=".55"/><text x="${X(R.snapA) + 6}" y="${Y[1] + 4}" fill="#93c5fd">read @ ${R.snapA >= R.T1 ? 'sees unshare' : 'misses unshare'}</text></g>`;
          s += `<g ${nx()}><rect x="${X(tmin)}" y="${Y[2] - 7}" width="${Math.max(2, X(R.snapB) - X(tmin))}" height="14" rx="4" fill="#7c3aed" opacity=".55"/><text x="${X(R.snapB) + 6}" y="${Y[2] + 4}" fill="#c4b5fd">read @ ${R.snapB >= R.T2 ? 'sees move' : 'misses move'}</text></g>`;
        }
        s += tick(R.tc, Y[3], '#e2e8f0', 'check(bob, view)', true);
        s += `<g ${nx()}><path d="M${X(R.tc)},${Y[3] - 8} L${X(R.snap)},${Y[2] + 10}" stroke="#e2e8f0" stroke-dasharray="4 3" fill="none"/></g>`;
        const vcol = R.leak ? '#ef4444' : '#22c55e';
        s += `<g ${nx()}><rect x="${Math.min(X(R.tc) + 14, W - 214)}" y="${Y[3] - 12}" width="200" height="24" rx="6" fill="${R.leak ? '#7f1d1d' : '#14532d'}"/><text x="${Math.min(X(R.tc) + 24, W - 204)}" y="${Y[3] + 4}" fill="${R.leak ? '#fecaca' : '#bbf7d0'}" font-weight="700">${R.leak ? 'ALLOW → SECRET LEAKED' : 'DENY → safe'}</text></g>`;
        s += `<line x1="${L}" x2="${W - 20}" y1="${H - 14}" y2="${H - 14}" stroke="#22304d"/><text x="${W - 22}" y="${H - 2}" text-anchor="end" fill="#64748b">time →  (${Math.round((tmax - tmin))} ms window)</text>`;
        void vcol;
        return s + '</svg>';
      }
      function neOnce() {
        const cfg = neCfg(); const R = neCompute(sim.rng(neSeed++), cfg);
        $('#ps-ne-svg').innerHTML = neDraw(R, cfg);
        const v = $('#ps-ne-verdict'); v.className = 'ps-verdict ' + (R.leak ? 'no' : 'yes'); v.textContent = R.leak ? 'LEAK' : 'SAFE';
        const stale = Math.round(R.tc - R.snap);
        let why;
        if (cfg.variant === 'A') why = R.leak ? `check read a snapshot ${stale} ms old — older than the removal (gap ${cfg.gap} ms). Bob is still "editor" there.` : R.fresh ? `replica was behind the zookie → read raised to ≥ t₂ (+${R.extra.toFixed(1)} ms). Removal visible.` : `snapshot (${stale} ms old) already includes the removal.`;
        else why = R.leak ? 'the doc-parent shard showed the move, the folder-ACL shard did not show the unshare — no single consistent snapshot.' : cfg.cons ? 'one timestamp for both shards: if the move is visible, the earlier unshare is too.' : 'this time the reads happened to be fresh enough (or missed the move). Run trials.';
        $('#ps-ne-why').textContent = why;
      }
      function neTrials() {
        const cfg = neCfg(); const r = sim.rng(neSeed++ * 31);
        let leaks = 0, fresh = 0; const ex = [];
        for (let i = 0; i < 2000; i++) { const R = neCompute(r, cfg); if (R.leak) leaks++; if (R.fresh) fresh++; ex.push(R.extra); }
        ex.sort((a, b) => a - b);
        setStat('ps-ne-st-leak', (leaks / 20).toFixed(1) + ' %', leaks ? 'bad' : 'good');
        setStat('ps-ne-st-fresh', (fresh / 20).toFixed(1) + ' %', fresh > 600 ? 'warn' : null);
        setStat('ps-ne-st-lat', ex[1000].toFixed(1) + ' / ' + ex[1980].toFixed(1) + ' ms');
        neOnce();
      }
      const neLabels = () => {
        $('#ps-ne-stale-v').textContent = (+$('#ps-ne-stale').value / 1000).toFixed(2).replace(/\.?0+$/, '') + ' s';
        $('#ps-ne-gap-v').textContent = $('#ps-ne-gap').value + ' ms';
      };
      ['#ps-ne-stale', '#ps-ne-gap'].forEach((id) => $(id).addEventListener('input', neLabels));
      ['#ps-ne-variant', '#ps-ne-zk', '#ps-ne-cons'].forEach((id) => $(id).addEventListener('change', neOnce));
      $('#ps-ne-run').addEventListener('click', neOnce);
      $('#ps-ne-trials').addEventListener('click', neTrials);
      neLabels(); neOnce();

      // ---------------- Lab 3: live revocation ----------------
      const RV_COL = { bob: '#60a5fa', carol: '#f472b6', dan: '#a3e635' };
      const WORDS = ['launch', 'plan', 'Q3', 'budget', 'risk', 'owner', 'metric', 'scope', 'draft', 'notes', 'goal', 'ship'];
      const rvlog = sim.logger($('#ps-rv-log'), { max: 120 });
      $('#ps-rv-log').style.height = '150px';
      let RV;
      const canEdit = (r) => r === 'editor' || r === 'owner';
      function rvReset() {
        RV = { t: 0, rand: sim.rng(11), truth: { bob: 'editor', carol: 'editor', dan: 'viewer' }, doc: [], events: [],
          change: null, checks: 0, leak: 0, rej: 0, nextPeriodic: 0, clients: {} };
        for (const n of ['bob', 'carol', 'dan']) {
          const role = RV.truth[n];
          RV.clients[n] = { n, ui: role, srv: role, state: 'open', next: 400 + Math.random() * 600, queued: 0, acc: 0, cacheAt: 0, note: '' };
        }
        RV.checks = 3; // fresh check at join
        RV.nextPeriodic = periodMs();
        rvlog.clear(); rvlog.log('3 sockets joined; fresh check at join pinned roles: bob=editor, carol=editor, dan=viewer', 'info');
        rvRender();
      }
      const periodMs = () => +$('#ps-rv-period').value * 1000;
      const lagMs = () => +$('#ps-rv-lag').value;
      const mode = () => $('#ps-rv-mode').value;
      function enforce(cl, role, how) {
        if (cl.state === 'closed' || cl.state === 'offline') return;
        if (role === cl.srv) return;
        const ch = RV.change; const exp = ch && ch.who === cl.n ? RV.t - ch.at : null;
        if (role === 'none') {
          cl.state = 'closed'; cl.srv = 'none'; cl.ui = 'none'; cl.note = 'closed 4403 access_revoked';
          rvlog.log(`t=${(RV.t / 1000).toFixed(1)}s ${how}: ${cl.n} → NONE · in-flight ops dropped · socket closed <b>4403</b>`, 'err');
        } else {
          cl.srv = role; cl.note = 'server gate → ' + role;
          rvlog.log(`t=${(RV.t / 1000).toFixed(1)}s ${how}: ${cl.n} downgraded → <b>${role}</b> (server gate first, then UI)`, 'warn');
          const at = RV.t + 60; RV.events.push({ at, type: 'ui', who: cl.n, role });
        }
        if (exp != null && ch.enforcedAt == null) ch.enforcedAt = RV.t;
      }
      function recheckAll(how) {
        for (const cl of Object.values(RV.clients)) {
          if (cl.state !== 'open') continue;
          RV.checks++;
          enforce(cl, RV.truth[cl.n], how);
        }
      }
      function rvChange(who, role) {
        if (RV.truth[who] === role) return;
        RV.truth[who] = role;
        RV.change = { who, at: RV.t, enforcedAt: null, role };
        rvlog.log(`t=${(RV.t / 1000).toFixed(1)}s ACL write: ${who} → ${role} (zookie z=${RV.t}) · outbox → acl-changes`, 'db');
        const m = mode();
        if (m === 'push') RV.events.push({ at: RV.t + lagMs(), type: 'acl' });
        if (m === 'open') rvlog.log('strategy "check only at open": nothing will notice until reconnect', 'dim');
        const cl = RV.clients[who];
        if (cl.state === 'offline' && RV.change) rvlog.log(`${who} is offline — the change will be enforced on reconnect`, 'dim');
      }
      function serverOp(cl, words) {
        if (mode() === 'perop' && RV.t - cl.cacheAt >= periodMs()) {
          RV.checks++; cl.cacheAt = RV.t;
          enforce(cl, RV.truth[cl.n], 'per-op check (cache expired)');
          if (cl.state === 'closed') return false;
        }
        if (canEdit(cl.srv)) {
          words.forEach((w) => RV.doc.push({ a: cl.n, w }));
          cl.acc += words.length;
          if (!canEdit(RV.truth[cl.n])) { RV.leak += words.length; rvlog.log(`t=${(RV.t / 1000).toFixed(1)}s accepted op from ${cl.n} <b>after revocation</b> ("${words.join(' ')}")`, 'miss'); }
          return true;
        }
        RV.rej += words.length;
        rvlog.log(`t=${(RV.t / 1000).toFixed(1)}s op from ${cl.n} rejected FORBIDDEN → client rolls back, goes ${cl.srv}`, 'warn');
        cl.ui = cl.srv;
        return false;
      }
      function rvTick() {
        RV.t += 250;
        const m = mode();
        RV.events.sort((a, b) => a.at - b.at);
        while (RV.events.length && RV.events[0].at <= RV.t) {
          const ev = RV.events.shift();
          if (ev.type === 'acl') { rvlog.log(`t=${(RV.t / 1000).toFixed(1)}s acl-changes event → router → doc_routes → session server re-checks (at_least_as_fresh z)`, 'info'); recheckAll('push re-check'); }
          if (ev.type === 'ui') { const cl = RV.clients[ev.who]; if (cl.state === 'open') { cl.ui = ev.role; cl.note = 'read-only UI'; } }
        }
        if (m === 'periodic' && RV.t >= RV.nextPeriodic) { recheckAll('periodic re-check'); RV.nextPeriodic = RV.t + periodMs(); }
        for (const cl of Object.values(RV.clients)) {
          if (RV.t < cl.next) continue;
          cl.next = RV.t + 500 + RV.rand() * 700;
          if (!canEdit(cl.ui)) continue;
          const w = WORDS[Math.floor(RV.rand() * WORDS.length)];
          if (cl.state === 'offline') { cl.queued++; continue; }
          if (cl.state === 'open') serverOp(cl, [w]);
        }
        rvRender();
      }
      function rvRender() {
        $('#ps-rv-clock').textContent = (RV.t / 1000).toFixed(1) + ' s';
        const docHtml = RV.doc.slice(-16).map((x) => `<span style="color:${RV_COL[x.a]}">${x.w}</span>`).join(' ');
        $('#ps-rv-clients').innerHTML = Object.values(RV.clients).map((cl) => {
          const cls = cl.state === 'closed' ? 'closed' : cl.state === 'offline' ? 'offline' : cl.ui;
          const dot = cl.state === 'closed' ? '#ef4444' : cl.state === 'offline' ? '#64748b' : '#22c55e';
          const body = cl.state === 'closed' ? '<span style="color:#fca5a5">🔒 You no longer have access to this document.</span><br><span class="dim">local unsent text kept for copy-out</span>' : docHtml || '<span class="dim">(empty doc)</span>';
          return `<div class="ps-client ${cls}"><h4><span><span class="ps-dot" style="background:${dot}"></span><span style="color:${RV_COL[cl.n]}">${cl.n}</span></span><span class="ps-role ${cl.state === 'closed' ? 'none' : cl.ui}">${cl.state === 'closed' ? 'no access' : cl.ui}</span></h4>
            <div class="ps-doc">${body}</div>
            <div class="ps-kv"><span>socket</span><b>${cl.state === 'open' ? 'open' : cl.state === 'offline' ? 'offline (queueing)' : 'closed 4403'}</b>
            <span>ACL truth / server gate</span><b>${RV.truth[cl.n]} / ${cl.srv}</b>
            <span>ops accepted</span><b>${cl.acc}</b>${cl.queued ? `<span>queued offline</span><b>${cl.queued}</b>` : ''}</div></div>`;
        }).join('');
        const ch = RV.change;
        if (!ch) setStat('ps-rv-st-exp', '—');
        else if (ch.enforcedAt != null) setStat('ps-rv-st-exp', ((ch.enforcedAt - ch.at) / 1000).toFixed(2) + ' s', ch.enforcedAt - ch.at > 5000 ? 'bad' : 'good');
        else setStat('ps-rv-st-exp', 'open ' + ((RV.t - ch.at) / 1000).toFixed(1) + ' s…', 'bad');
        setStat('ps-rv-st-leak', RV.leak, RV.leak ? 'bad' : 'good');
        setStat('ps-rv-st-checks', RV.checks);
        setStat('ps-rv-st-rej', RV.rej, RV.rej ? 'warn' : null);
      }
      $('#ps-rv-remove').addEventListener('click', () => rvChange('bob', 'none'));
      $('#ps-rv-down').addEventListener('click', () => rvChange('carol', 'viewer'));
      $('#ps-rv-offline').addEventListener('click', () => {
        const cl = RV.clients.bob; if (cl.state !== 'open') return;
        cl.state = 'offline'; rvlog.log(`t=${(RV.t / 1000).toFixed(1)}s bob goes offline — keeps typing into the local IndexedDB queue`, 'dim');
      });
      $('#ps-rv-reconnect').addEventListener('click', () => {
        const cl = RV.clients.bob; if (cl.state !== 'offline') return;
        RV.checks++;
        const role = RV.truth.bob;
        if (role === 'none') {
          cl.state = 'closed'; cl.srv = 'none'; cl.ui = 'none'; RV.rej += cl.queued;
          rvlog.log(`t=${(RV.t / 1000).toFixed(1)}s bob reconnects → fresh check at join = NONE → <b>${cl.queued} queued ops rejected</b>, socket closed 4403`, 'err');
          if (RV.change && RV.change.who === 'bob' && RV.change.enforcedAt == null) RV.change.enforcedAt = RV.t;
          cl.queued = 0;
        } else {
          cl.state = 'open'; cl.srv = role;
          const q = cl.queued; cl.queued = 0;
          const words = Array.from({ length: q }, (_, i) => WORDS[i % WORDS.length]);
          rvlog.log(`t=${(RV.t / 1000).toFixed(1)}s bob reconnects → fresh check = ${role} → replaying ${q} queued ops (rebased via OT)`, 'ok');
          if (q) serverOp(cl, words);
        }
        rvRender();
      });
      $('#ps-rv-reset').addEventListener('click', rvReset);
      const rvLabels = () => {
        $('#ps-rv-period-v').textContent = $('#ps-rv-period').value + ' s';
        $('#ps-rv-lag-v').textContent = $('#ps-rv-lag').value + ' ms';
      };
      ['#ps-rv-period', '#ps-rv-lag'].forEach((id) => $(id).addEventListener('input', rvLabels));
      $('#ps-rv-mode').addEventListener('change', () => { rvlog.log('strategy → ' + $('#ps-rv-mode').selectedOptions[0].textContent, 'info'); if (RV) RV.nextPeriodic = RV.t + periodMs(); });
      rvLabels(); rvReset();
      ctx.interval(rvTick, 100);

      // ---------------- Lab 4: policy matrix ----------------
      let lastRoles = {};
      function pmRender() {
        const cfg = {
          access: $('#ps-pm-access').value, linkRole: $('#ps-pm-linkrole').value, discoverable: $('#ps-pm-disc').checked,
          allowExternal: $('#ps-pm-ext').checked, allowAnyone: $('#ps-pm-anyone').checked,
        };
        const rows = PERSONAS.map((p) => {
          const r = p.id === 'alice' ? { role: 'owner', why: 'owner' } : policyEval(p, cfg);
          const changed = lastRoles[p.id] && lastRoles[p.id] !== r.role;
          lastRoles[p.id] = r.role;
          return `<tr class="${changed ? 'ps-changed' : ''}"><td><b>${p.name}</b><div class="small dim">${p.note}</div></td><td class="mono small">${p.dom || '—'}</td><td>${p.link ? '🔗' : '—'}</td>
            <td>${p.explicit ? `<span class="ps-role ${p.explicit}">${p.explicit}</span>` : p.group ? `<span class="ps-role ${p.group}">${p.group}</span> <span class="small dim">via group</span>` : '—'}</td>
            <td><span class="ps-role ${r.role}">${r.role === 'none' ? 'no access' : r.role}</span></td><td class="small">${c.esc(r.why)}</td></tr>`;
        }).join('');
        $('#ps-pm-out').innerHTML = `<table class="ps-matrix"><thead><tr><th>persona</th><th>domain</th><th>link</th><th>explicit grant</th><th>effective</th><th>why</th></tr></thead><tbody>${rows}</tbody></table>`;
        const t = ['doc:plan#owner@user:alice', 'doc:plan#editor@user:bob', 'doc:plan#commenter@group:eng#member',
          'doc:plan#viewer@user:erin' + (cfg.allowExternal ? '' : '   ⛔ suspended: external sharing disabled')];
        if (cfg.access === 'domain') t.push(`doc:plan#${cfg.linkRole}@domain:acme.com#member` + (cfg.discoverable ? '   (+ doc attr discoverable=true)' : '   (link required)'));
        if (cfg.access === 'anyone') t.push(`doc:plan#${cfg.linkRole}@user:*` + (cfg.allowAnyone ? '' : '   ⛔ org policy: evaluated as domain:acme.com#member'));
        $('#ps-pm-tuples').innerHTML = t.map((x) => c.esc(x)).join('<br>');
      }
      ['#ps-pm-access', '#ps-pm-linkrole', '#ps-pm-disc', '#ps-pm-ext', '#ps-pm-anyone'].forEach((id) => $(id).addEventListener('change', pmRender));
      pmRender();
    },
  });
})();
