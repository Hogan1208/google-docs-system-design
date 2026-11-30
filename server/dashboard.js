/* mini-Docs dashboard: one SSE stream (/api/stream, 2 frames/s) renders nodes, ring, leases, docs, op-log tail,
   latency chart, events; buttons POST to the chaos/bots APIs; a read-only SQL console. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
  const COLORS = ['#60a5fa', '#a78bfa', '#34d399', '#f472b6', '#fbbf24', '#22d3ee', '#fb7185', '#a3e635'];
  const nodeColor = {};
  const colorOf = (name) => nodeColor[name] || (nodeColor[name] = COLORS[Object.keys(nodeColor).length % COLORS.length]);

  async function api(method, path, body) {
    const r = await fetch('/api' + path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.message || j.error || 'HTTP ' + r.status);
    return j;
  }
  const post = (p, b) => api('POST', p, b || {});

  let last = null;
  let ring = null;
  const seenTail = new Set();

  /* ───────── stream ───────── */
  let es = null;
  function connect() {
    es = new EventSource('/api/stream');
    es.onopen = () => setConn('good', 'live (SSE, 2 frames/s)');
    es.onerror = () => setConn('bad', 'server unreachable — retrying');
    es.onmessage = (e) => {
      const f = JSON.parse(e.data);
      if (f.ring) {
        ring = f.ring;
        renderRing();
      }
      last = f;
      render(f);
    };
  }
  function setConn(kind, text) {
    $('db-dot').className = 'dot ' + kind;
    $('db-conn').className = 'pill ' + kind;
    $('db-conn-text').textContent = text;
  }

  function render(f) {
    const s = f.status;
    $('db-uptime').textContent = s.uptimeSec + ' s';
    $('db-sessions').textContent = s.sessions;
    $('db-ops').textContent = s.opsPerSec;
    $('db-p').textContent = s.latency.n ? `${s.latency.p50.toFixed(1)} / ${s.latency.p99.toFixed(1)} ms` : '—';
    const chaosOn = s.chaos.dbLatencyMs || s.chaos.dropAckRate || s.nodes.some((n) => n.status !== 'up');
    $('db-chaos').textContent = chaosOn ? [s.chaos.dbLatencyMs ? `DB +${s.chaos.dbLatencyMs}ms` : '', s.chaos.dropAckRate ? `drop ${Math.round(s.chaos.dropAckRate * 100)}% acks` : '', ...s.nodes.filter((n) => n.status !== 'up').map((n) => `${n.name} ${n.status}`)].filter(Boolean).join(' · ') : 'off';
    $('db-chaos-pill').className = 'pill ' + (chaosOn ? 'warn' : '');
    if (document.activeElement !== $('db-dblat')) {
      $('db-dblat').value = s.chaos.dbLatencyMs;
      $('db-dblat-v').textContent = s.chaos.dbLatencyMs + ' ms';
    }
    if (document.activeElement !== $('db-drop')) {
      $('db-drop').value = s.chaos.dropAckRate;
      $('db-drop-v').textContent = Math.round(s.chaos.dropAckRate * 100) + ' %';
    }
    $('db-k-ops').textContent = s.totals.ops;
    $('db-k-fenced').textContent = s.totals.fenced;
    $('db-k-dedupe').textContent = s.totals.dedupes;
    $('db-k-snap').textContent = s.totals.snapshots;
    renderNodes(s.nodes);
    renderOwners(s.owners, s.config.leaseTtlMs);
    renderDocs(f.docs);
    renderTail(f.tail);
    renderEvents(f.events);
    renderChart(f.latency.series);
    renderBots(f.bots);
    if (f.counts) {
      $('db-counts').textContent = Object.entries(f.counts).map(([k, v]) => `${k}:${v}`).join('  ');
      $('db-size').textContent = `server/data/docs.db ≈ ${(f.dbBytes / 1024).toFixed(0)} KiB (incl. WAL)`;
    }
    if (ring) renderRing();
  }

  function renderNodes(nodes) {
    $('db-nodes').innerHTML = nodes
      .map((n) => {
        const cls = n.status === 'dead' ? 'dead' : n.status === 'paused' ? 'paused' : n.suspect ? 'suspect' : '';
        const dot = n.status === 'dead' ? 'bad' : n.status === 'paused' || n.suspect ? 'warn' : 'good';
        const st = n.status === 'paused' ? `paused ${(n.pausedForMs / 1000).toFixed(1)}s${n.suspect ? ' · SUSPECT' : ''}` : n.status;
        return `<div class="node ${cls}" data-node="${esc(n.name)}">
          <h3><span class="dot ${dot}"></span><span style="color:${colorOf(n.name)}">${esc(n.name)}</span><span class="spacer"></span><span class="small muted">${esc(st)}</span></h3>
          <div class="meta">${n.sessions} sessions · ${n.opsPerSec} ops/s · ring ${n.ringShare}%${n.inbox ? ` · <span class="warn">${n.inbox} queued</span>` : ''}</div>
          <div class="docs">${n.docs.map((d) => `<span title="${d.sessions} sessions">${esc(d.id)} r${d.rev} e${d.epoch}</span>`).join('') || '<span class="dim">no docs loaded</span>'}</div>
          <div class="btns">${
            n.status === 'dead'
              ? `<button class="good" data-act="revive">♻️ revive</button>`
              : `<button class="danger" data-act="kill">💥 kill</button><button class="danger" data-act="pause" ${n.status === 'paused' ? 'disabled' : ''}>⏸ pause</button>`
          }</div></div>`;
      })
      .join('');
  }
  $('db-nodes').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const node = b.closest('.node').dataset.node;
    const act = b.dataset.act;
    post('/chaos/' + act, { node, seconds: Number($('db-pause-s').value) || 8 }).catch(alert);
  });

  function renderOwners(owners, ttl) {
    $('db-owners').tBodies[0].innerHTML =
      owners
        .map((o) => {
          const pct = Math.max(0, Math.min(100, (o.remainingMs / ttl) * 100));
          const holder = o.holder !== 'up' ? ` <span class="${o.holder === 'dead' ? 'bad' : 'warn'}">(${esc(o.holder)})</span>` : '';
          return `<tr><td class="mono">${esc(o.doc)}</td><td style="color:${colorOf(o.node)}">${esc(o.node)}${holder}</td><td class="mono">${o.epoch}</td>
            <td>${o.valid ? `<div class="bar ${pct < 40 ? 'low' : ''}"><i style="width:${pct}%"></i></div><span class="small mono">${(o.remainingMs / 1000).toFixed(1)} s</span>` : '<span class="bad small">expired</span>'}</td>
            <td class="small mono">${o.preference.map(esc).join(' → ')}</td></tr>`;
        })
        .join('') || '<tr><td colspan="5" class="muted">no leases yet — open a doc in the editor</td></tr>';
  }

  let docOptions = '';
  function renderDocs(docs) {
    $('db-docs').tBodies[0].innerHTML = docs
      .map((d) => {
        const inv = d.invariant;
        const invHtml = !inv ? '<span class="dim">—</span>' : inv.ok ? `<span class="good">✓ @${inv.rev}</span>` : `<span class="bad">✗ @${inv.rev}</span>`;
        const eds = d.editors.map((e) => `<span title="${esc(e.kind)}" style="color:${e.color}">${esc(e.user)}${e.kind === 'bot' ? '🤖' : ''}</span>`).join(' ');
        return `<tr><td><a class="mono" href="editor.html?doc=${encodeURIComponent(d.id)}&user=alice" target="_blank" title="${esc(d.title)}">${esc(d.id)}</a></td>
          <td class="mono">${d.head_rev}</td><td class="mono">${d.snapshot_rev}</td><td class="mono">${d.owner_epoch}</td>
          <td style="color:${d.owner ? colorOf(d.owner) : 'inherit'}">${esc(d.owner || '—')}</td><td class="mono">${d.opsPerSec}</td>
          <td class="small">${eds || '<span class="dim">none</span>'}</td><td>${invHtml}</td>
          <td><button data-verify="${esc(d.id)}" title="replay snapshot + op log from SQLite and compare with the owner's memory">verify</button> <button data-snap="${esc(d.id)}">snapshot</button></td></tr>`;
      })
      .join('');
    const opts = docs.map((d) => `<option value="${esc(d.id)}">${esc(d.id)}</option>`).join('');
    if (opts !== docOptions) {
      const sel = $('db-doc');
      const v = sel.value;
      sel.innerHTML = opts;
      if (v && docs.some((d) => d.id === v)) sel.value = v;
      docOptions = opts;
    }
  }
  $('db-docs').addEventListener('click', async (e) => {
    const v = e.target.dataset.verify;
    const s = e.target.dataset.snap;
    try {
      if (v) {
        const r = await api('GET', `/docs/${encodeURIComponent(v)}/verify`);
        alert(`${v}: ${r.ok ? '✓ consistent' : '✗ MISMATCH'}\n\nSQLite replay: snapshot@${r.replay.fromSnapshot} + ${r.replay.tailOps} tail ops → rev ${r.replay.rev}, ${r.replay.chars} chars, checksum ${r.replay.sum}` + (r.memory ? `\nowner ${r.memory.node} (epoch ${r.memory.epoch}) memory: rev ${r.memory.rev}, checksum ${r.memory.sum}` : '\n(doc not loaded on any node)'));
      }
      if (s) await post(`/docs/${encodeURIComponent(s)}/snapshot`);
    } catch (err) {
      alert(err.message);
    }
  });

  function renderTail(rows) {
    if (!rows || !rows.length) return;
    const tb = $('db-tail').tBodies[0];
    for (const r of rows) {
      if (seenTail.has(r.seq)) continue;
      seenTail.add(r.seq);
      const tr = document.createElement('tr');
      tr.className = 'new';
      const op = r.op.length > 60 ? r.op.slice(0, 58) + '…' : r.op;
      tr.innerHTML = `<td class="mono">${esc(r.doc)}</td><td class="mono">${r.rev}</td><td class="mono small">${esc(r.client_id)} · ${r.client_seq}</td><td class="mono small">${esc(op)}</td><td class="small" style="color:${colorOf(r.node)}">${esc(r.node)}@${r.epoch}</td><td class="mono">${r.transformed || ''}</td><td class="mono">${r.ms}</td>`;
      tb.insertBefore(tr, tb.firstChild);
    }
    while (tb.rows.length > 60) tb.deleteRow(tb.rows.length - 1);
    $('db-tail-n').textContent = `${seenTail.size} rows streamed`;
  }

  const eventsAll = [];
  function renderEvents(evs) {
    if (evs && evs.length) eventsAll.push(...evs);
    while (eventsAll.length > 400) eventsAll.shift();
    if (!evs || !evs.length) return;
    paintEvents();
  }
  function paintEvents() {
    const f = $('db-filter').value;
    const el = $('db-log');
    const stick = el.scrollTop + el.clientHeight >= el.scrollHeight - 20;
    el.innerHTML = eventsAll
      .filter((e) => !f || e.kind === f)
      .slice(-200)
      .map((e) => `<div class="k-${esc(e.kind)}">${new Date(e.ts).toTimeString().slice(0, 8)} [${esc(e.kind)}] ${esc(e.text)}</div>`)
      .join('');
    if (stick) el.scrollTop = el.scrollHeight;
  }
  $('db-filter').addEventListener('change', paintEvents);

  function renderChart(series) {
    const cv = $('db-chart');
    const dpr = window.devicePixelRatio || 1;
    const W = cv.clientWidth;
    const H = cv.clientHeight;
    if (cv.width !== W * dpr) {
      cv.width = W * dpr;
      cv.height = H * dpr;
    }
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const pts = series.slice(-60);
    const max = Math.max(5, ...pts.map((p) => p.p99 || 0)) * 1.15;
    g.strokeStyle = '#22304d';
    g.fillStyle = '#64748b';
    g.font = '10px ui-monospace, monospace';
    for (let i = 0; i <= 3; i++) {
      const y = H - 14 - ((H - 24) * i) / 3;
      g.beginPath();
      g.moveTo(30, y);
      g.lineTo(W, y);
      g.stroke();
      g.fillText(((max * i) / 3).toFixed(max < 20 ? 1 : 0), 0, y + 3);
    }
    g.fillText('ms · last 60 s', W - 80, 10);
    const x = (i) => 30 + ((W - 34) * i) / 59;
    const y = (v) => H - 14 - ((H - 24) * v) / max;
    const off = 60 - pts.length;
    [['p99', '#ef4444'], ['p95', '#eab308'], ['p50', '#60a5fa']].forEach(([k, col]) => {
      g.strokeStyle = col;
      g.lineWidth = 1.6;
      g.beginPath();
      pts.forEach((p, i) => (i ? g.lineTo(x(i + off), y(p[k] || 0)) : g.moveTo(x(i + off), y(p[k] || 0))));
      g.stroke();
      g.fillStyle = col;
      g.fillText(k, 36 + ['p50', 'p95', 'p99'].indexOf(k) * 32, 10);
    });
  }

  function renderRing() {
    const svg = $('db-ring');
    const status = {};
    if (last) for (const n of last.status.nodes) status[n.name] = n.status;
    const R = 92;
    const cx = 110;
    const cy = 110;
    const pos = (h, r) => {
      const a = (h / 4294967296) * Math.PI * 2 - Math.PI / 2;
      return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
    };
    let html = `<circle cx="${cx}" cy="${cy}" r="${R}" fill="none" stroke="#22304d" stroke-width="10"/>`;
    for (const p of ring) {
      const [x1, y1] = pos(p.h, R - 5);
      const [x2, y2] = pos(p.h, R + 5);
      const dead = status[p.node] && status[p.node] !== 'up';
      html += `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${colorOf(p.node)}" stroke-width="1.6" opacity="${dead ? 0.18 : 0.95}"/>`;
    }
    if (last) {
      last.docs.forEach((d, i) => {
        const h = fnv(d.id);
        const [x, y] = pos(h, R - 22);
        html += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.5" fill="${d.owner ? colorOf(d.owner) : '#64748b'}"/><text x="${(x + 5).toFixed(1)}" y="${(y + 3 + (i % 2) * 8).toFixed(1)}">${esc(d.id.replace(/^doc-/, ''))}</text>`;
      });
      const names = [...new Set(ring.map((p) => p.node))];
      names.forEach((n, i) => {
        html += `<text x="${cx - 30}" y="${cy - 12 + i * 12}" style="fill:${colorOf(n)}">■ ${esc(n)}${status[n] && status[n] !== 'up' ? ' (' + status[n] + ')' : ''}</text>`;
      });
    }
    svg.innerHTML = html;
  }
  // must match server/lib/ring.js key hashing (fnv1a + fmix) so docs land on the right arc
  function fnv(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
    return h >>> 0;
  }

  function renderBots(list) {
    $('db-bots').tBodies[0].innerHTML =
      list
        .map((b) => {
          const v = b.verdict;
          return `<tr><td class="mono small">${esc(b.user)}</td><td class="mono small">${esc(b.doc)}</td><td class="small">${b.connected ? esc(b.state) : '<span class="warn">reconnecting</span>'}${b.pending ? ` (${b.pending})` : ''}</td><td class="mono">${b.rev}</td><td class="small">${esc(b.node || '—')}</td><td class="mono">${b.ackP50 == null ? '—' : b.ackP50 + 'ms'}</td><td>${!v ? '—' : v.ok ? '<span class="good">✓</span>' : '<span class="bad">✗</span>'}</td></tr>`;
        })
        .join('') || '<tr><td colspan="7" class="muted">no bots running</td></tr>';
    $('db-bot-sum').textContent = list.length ? `${list.length} bots, ${list.reduce((a, b) => a + b.reconnects, 0)} reconnects` : '';
  }

  /* ───────── controls ───────── */
  const target = () => ({ doc: $('db-doc').value });
  $('db-kill').addEventListener('click', () => post('/chaos/kill', target()).catch((e) => alert(e.message)));
  $('db-pause').addEventListener('click', () => post('/chaos/pause', { ...target(), seconds: Number($('db-pause-s').value) || 8 }).catch((e) => alert(e.message)));
  $('db-revive').addEventListener('click', () => post('/chaos/revive'));
  $('db-restore').addEventListener('click', () => post('/chaos/restore'));
  $('db-dblat').addEventListener('input', (e) => ($('db-dblat-v').textContent = e.target.value + ' ms'));
  $('db-dblat').addEventListener('change', (e) => post('/chaos/db-latency', { ms: Number(e.target.value) }));
  $('db-drop').addEventListener('input', (e) => ($('db-drop-v').textContent = Math.round(e.target.value * 100) + ' %'));
  $('db-drop').addEventListener('change', (e) => post('/chaos/drop-acks', { rate: Number(e.target.value) }));
  $('db-bot-start').addEventListener('click', () =>
    post('/bots', { doc: $('db-doc').value, count: Number($('db-bot-n').value), cps: Number($('db-bot-cps').value), latencyMs: Number($('db-bot-lat').value) }).catch((e) => alert(e.message))
  );
  $('db-bot-stop').addEventListener('click', () => api('DELETE', '/bots'));

  /* ───────── SQL console ───────── */
  async function loadPresets() {
    const { presets } = await api('GET', '/sql/presets');
    $('db-preset').innerHTML = presets.map((p, i) => `<option value="${i}">${esc(p.name)}</option>`).join('');
    $('db-preset').onchange = () => {
      $('db-sql').value = presets[$('db-preset').value].sql;
      runSql();
    };
    $('db-sql').value = presets[0].sql;
    runSql();
  }
  async function runSql() {
    $('db-sql-msg').textContent = 'running…';
    try {
      const r = await post('/sql', { sql: $('db-sql').value });
      $('db-sql-msg').innerHTML = `<span class="good">${r.rows.length} row(s) in ${r.ms} ms${r.truncated ? ' (capped at 200)' : ''}</span>`;
      $('db-sql-out').innerHTML = `<table class="t"><thead><tr>${r.columns.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${r.rows
        .map((row) => `<tr>${r.columns.map((c) => `<td class="mono small">${esc(typeof row[c] === 'string' && row[c].length > 140 ? row[c].slice(0, 138) + '…' : row[c])}</td>`).join('')}</tr>`)
        .join('')}</tbody></table>`;
    } catch (e) {
      $('db-sql-msg').innerHTML = `<span class="bad">${esc(e.message)}</span>`;
    }
  }
  $('db-run').addEventListener('click', runSql);
  $('db-sql').addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') runSql();
  });

  connect();
  loadPresets().catch((e) => ($('db-sql-msg').textContent = e.message));
})();
