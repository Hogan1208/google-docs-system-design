'use strict';
/* REST API (JSON + CORS) and the SSE stream that drives the dashboard and the course page's live panels. */
const OT = require('./lib/ot');
const { Router, HttpError, reply, CORS } = require('./lib/http');
const { SQL_PRESETS, nowIso } = require('./lib/db');

function buildApi({ cluster, store, bots }) {
  const r = new Router();

  r.add('GET', '/api/status', () => ({ ...cluster.status(), bots: bots.list().length, docs: cluster.docsView().length }));
  r.add('GET', '/api/nodes', () => ({ nodes: cluster.nodeView(), ring: cluster.ringView() }));
  r.add('GET', '/api/owners', () => ({ owners: cluster.ownersView() }));
  r.add('GET', '/api/ring', () => ({ points: cluster.ringView(), shares: cluster.ring.shares() }));
  r.add('GET', '/api/metrics', () => ({ latency: cluster.latencyView(), status: cluster.status() }));
  r.add('GET', '/api/events', ({ query }) => {
    const since = Number(query.get('since') || 0);
    return { events: cluster.events.filter((e) => e.seq > since).slice(-200) };
  });
  r.add('GET', '/api/oplog', ({ query }) => {
    const limit = Math.max(1, Math.min(100, Number(query.get('limit') || 20)));
    return { rows: cluster.tail.slice(-limit).reverse() };
  });
  r.add('GET', '/api/tables', () => ({ counts: store.tableCounts(), dbBytes: store.dbBytes(), file: 'server/data/docs.db' }));

  /* ---------- documents ---------- */
  r.add('GET', '/api/docs', () => ({ docs: cluster.docsView() }));
  r.add('POST', '/api/docs', ({ body }) => {
    const d = store.createDoc(body.title, body.user, body.linkRole === undefined ? 'editor' : body.linkRole);
    cluster.event('info', `new document ${d.id} "${d.title}"`, { doc: d.id });
    return reply(201, d);
  });
  r.add('GET', '/api/docs/:id', ({ params }) => {
    const v = cluster.verify(params.id);
    if (!v) throw new HttpError(404, 'no_such_doc');
    const row = store.q.doc.get(params.id);
    return { ...row, text: v.text, acl: store.q.acl.all(params.id), owner: cluster.registry.get(params.id) };
  });
  r.add('GET', '/api/docs/:id/ops', ({ params, query }) => {
    const from = Number(query.get('from') || 0);
    const limit = Math.max(1, Math.min(500, Number(query.get('limit') || 50)));
    return { ops: store.opsAfter(params.id, from).slice(0, limit) };
  });
  r.add('GET', '/api/docs/:id/verify', ({ params }) => {
    const v = cluster.verify(params.id);
    if (!v) throw new HttpError(404, 'no_such_doc');
    return v;
  });
  r.add('POST', '/api/docs/:id/snapshot', ({ params }) => {
    for (const n of cluster.nodes.values()) {
      const d = n.status === 'up' && n.docs.get(params.id);
      if (d) return { ok: n.snapshot(d, 'manual'), rev: d.rev };
    }
    throw new HttpError(409, 'not_loaded', 'doc is not open on any live node');
  });

  /* ---------- Stage 0: whole-document save, last writer wins ---------- */
  function s0row(id) {
    let row = store.q.s0get.get(id);
    if (!row) {
      const v = cluster.verify(id);
      if (!v) throw new HttpError(404, 'no_such_doc');
      const d = store.q.doc.get(id);
      store.q.s0ins.run(id, d.owner_id, d.title, v.text, 'seed');
      row = store.q.s0get.get(id);
    }
    return row;
  }
  r.add('GET', '/api/docs/:id/content', ({ params }) => s0row(params.id));
  r.add('PUT', '/api/docs/:id/content', ({ params, body }) => {
    const cur = s0row(params.id);
    const content = String(body.content === undefined ? '' : body.content);
    if (content.length > 1020000) throw new HttpError(413, 'too_large', 'doc limit is ~1.02 M chars');
    const user = String(body.user || 'anon').slice(0, 24);
    const base = Number(body.baseVersion);
    if (body.check) {
      // optimistic lock: UPDATE … WHERE id = ? AND version = ?   → 0 rows = someone saved first
      const res = store.q.s0occ.run(content, user, nowIso(), params.id, base);
      if (res.changes === 0) {
        cluster.event('s0', `S0 ${params.id}: ${user}'s save REJECTED (based on v${base}, current v${cur.version} by ${cur.updated_by}) → "someone else edited, reload" — safe, but still not collaboration`, { doc: params.id });
        return reply(409, { error: 'conflict', message: `document changed (now v${cur.version} by ${cur.updated_by})`, current: store.q.s0get.get(params.id) });
      }
    } else store.q.s0lww.run(content, user, nowIso(), params.id);
    const row = store.q.s0get.get(params.id);
    const clobbered = Number.isFinite(base) && base < cur.version;
    if (clobbered) cluster.event('s0', `S0 ${params.id}: ${user} saved v${row.version} on top of v${base} — the edits in v${base + 1}…v${cur.version} (last by ${cur.updated_by}) were SILENTLY OVERWRITTEN (last writer wins)`, { doc: params.id });
    else cluster.event('s0', `S0 ${params.id}: ${user} saved whole doc → v${row.version} (${content.length} chars rewritten for a tiny edit)`, { doc: params.id, throttle: 's0:' + params.id });
    return { ...row, clobbered, lostVersions: clobbered ? cur.version - base : 0 };
  });

  /* ---------- SQL console (read-only connection) ---------- */
  r.add('GET', '/api/sql/presets', () => ({ presets: SQL_PRESETS }));
  r.add('POST', '/api/sql', ({ body }) => {
    try {
      return store.query(body.sql);
    } catch (e) {
      throw new HttpError(e.status || 400, e.code || 'sql_error', e.message);
    }
  });

  /* ---------- bots ---------- */
  r.add('GET', '/api/bots', () => ({ bots: bots.list() }));
  r.add('POST', '/api/bots', ({ body }) => bots.start(body || {}));
  r.add('DELETE', '/api/bots', ({ query }) => bots.stop(query.get('doc') || undefined));

  /* ---------- chaos ---------- */
  r.add('POST', '/api/chaos/kill', ({ body }) => cluster.kill(body));
  r.add('POST', '/api/chaos/revive', ({ body }) => cluster.revive(body));
  r.add('POST', '/api/chaos/pause', ({ body }) => cluster.pause(body));
  r.add('POST', '/api/chaos/db-latency', ({ body }) => cluster.setChaos({ dbLatencyMs: body.ms }));
  r.add('POST', '/api/chaos/drop-acks', ({ body }) => cluster.setChaos({ dropAckRate: body.rate }));
  r.add('POST', '/api/chaos/restore', () => cluster.restore());

  /* ---------- SSE stream for the dashboard ---------- */
  const streams = new Set();
  let counts = null;
  let countsAt = 0;
  r.add(
    'GET',
    '/api/stream',
    (ctx, req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', ...CORS });
      res.write('retry: 1500\n\n');
      const c = { res, ev: Number(ctx.query.get('since') || 0), tail: 0, first: true };
      streams.add(c);
      req.on('close', () => streams.delete(c));
      push(c);
    },
    { raw: true }
  );
  function frame(c) {
    const now = Date.now();
    if (!counts || now - countsAt > 2000) {
      counts = { counts: store.tableCounts(), dbBytes: store.dbBytes() };
      countsAt = now;
    }
    const events = cluster.events.filter((e) => e.seq > c.ev).slice(-80);
    const tail = cluster.tail.filter((t) => t.seq > c.tail).slice(-40);
    if (events.length) c.ev = events[events.length - 1].seq;
    if (tail.length) c.tail = tail[tail.length - 1].seq;
    const out = {
      t: now,
      status: cluster.status(),
      docs: cluster.docsView(),
      latency: cluster.latencyView(),
      events,
      tail,
      bots: bots.list(),
      ...counts,
    };
    if (c.first) {
      out.ring = cluster.ringView();
      c.first = false;
    }
    return out;
  }
  function push(c) {
    try {
      c.res.write('data: ' + JSON.stringify(frame(c)) + '\n\n');
    } catch (e) {
      streams.delete(c);
    }
  }
  const timer = setInterval(() => {
    for (const c of streams) push(c);
  }, 500);
  timer.unref();
  r.closeStreams = () => {
    clearInterval(timer);
    for (const c of streams) c.res.end();
  };

  r.add('GET', '/api/ot/transform', ({ query }) => {
    // tiny playground endpoint: /api/ot/transform?a=[...]&b=[...]
    const a = JSON.parse(query.get('a') || '[]');
    const b = JSON.parse(query.get('b') || '[]');
    const [a1, b1] = OT.transform(a, b);
    return { a1, b1 };
  });

  return r;
}

module.exports = { buildApi };
