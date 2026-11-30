/* mini-Docs collaborative editor: textarea + overlay (remote cursors), Jupiter OT client, latency/offline simulation,
   frames log, and a Stage-0 "Save button" mode for contrast. Classic script; needs lib/ot.js + lib/ot-client.js. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const DOC = params.get('doc') || 'doc-welcome';
  const USER = (params.get('user') || 'alice').replace(/[^\w.-]/g, '').slice(0, 24) || 'alice';
  const CLIENT_ID = `${USER}-${Math.random().toString(36).slice(2, 7)}`;
  const WS_URL = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
  const API = '/api';

  const ta = $('ed-text');
  const overlay = $('ed-overlay');
  const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);

  $('ed-docid').textContent = DOC;
  $('ed-user').textContent = USER;
  $('ed-client').textContent = CLIENT_ID;
  document.title = `${USER} · ${DOC} · mini-Docs`;
  const nextSel = $('ed-next-user');
  if (nextSel.value === USER) nextSel.value = USER === 'bob' ? 'carol' : 'bob';

  let mode = 's1';
  let ws = null;
  let offline = false;
  let latency = 0;
  let reconnects = 0;
  let backoff = 0;
  let reconnectTimer = null;
  let prevText = '';
  let composing = false;
  let role = 'editor';
  let myColor = '#60a5fa';
  const remotes = new Map(); // sid → {user, color, pos, anchor}
  const frames = { up: 0, down: 0 };
  let lastRtt = null;
  let verdict = null;

  /* ───────── OT client ───────── */
  const client = new OTClient({
    doc: DOC,
    clientId: CLIENT_ID,
    ackTimeoutMs: 2000,
    send: (m) => netSend(m),
    onRemote: (op) => {
      applyRemoteToTextarea(op);
      for (const r of remotes.values()) {
        r.pos = OT.transformCursor(r.pos, op, false);
        r.anchor = OT.transformCursor(r.anchor, op, false);
      }
      renderOverlay();
    },
    onAck: (ms) => {
      lastRtt = ms;
    },
    onChange: () => renderState(),
  });

  /* ───────── simulated network: order-preserving delay in both directions ───────── */
  let outAt = 0;
  let inAt = 0;
  function delayed(dir, fn) {
    if (!latency) return fn();
    const now = performance.now();
    const at = Math.max(now + latency, (dir === 'out' ? outAt : inAt) + 0.5);
    if (dir === 'out') outAt = at;
    else inAt = at;
    setTimeout(fn, at - now);
  }
  function netSend(m) {
    if (!ws || ws.readyState !== 1 || offline) return false;
    const sock = ws;
    logFrame('up', m);
    delayed('out', () => sock.readyState === 1 && sock.send(JSON.stringify(m)));
    return true;
  }

  function connect() {
    clearTimeout(reconnectTimer);
    if (offline || mode !== 's1') return;
    setConn('warn', reconnects ? `reconnecting… (#${reconnects})` : 'connecting…');
    const sock = new WebSocket(WS_URL);
    ws = sock;
    sock.onopen = () => {
      const open = { t: 'open', doc: DOC, user: USER, clientId: CLIENT_ID };
      if (client.rev > 0) Object.assign(open, { rev: client.rev, reconnect: true }); // resync from our last revision
      logFrame('up', open);
      delayed('out', () => sock.readyState === 1 && sock.send(JSON.stringify(open)));
    };
    sock.onmessage = (e) => {
      const m = JSON.parse(e.data);
      delayed('in', () => {
        if (sock !== ws) return;
        logFrame('down', m);
        onMessage(m);
      });
    };
    sock.onclose = (e) => {
      if (sock !== ws) return;
      ws = null;
      client.disconnected();
      remotes.clear();
      renderOverlay();
      renderPeople();
      logFrame('sys', `socket closed: code ${e.code}${e.reason ? ' — ' + e.reason : ''}`);
      if (offline || mode !== 's1') return;
      reconnects++;
      // exponential backoff with jitter (avoid a thundering herd when a node dies)
      backoff = Math.min(5000, backoff ? backoff * 2 : 250);
      const wait = backoff / 2 + Math.random() * (backoff / 2);
      setConn('bad', `disconnected (${e.code}) · retry in ${(wait / 1000).toFixed(1)} s`);
      reconnectTimer = setTimeout(connect, wait);
      $('ed-reconnects').textContent = reconnects;
    };
  }

  function onMessage(m) {
    switch (m.t) {
      case 'opened': {
        backoff = 0;
        role = m.role;
        myColor = m.color;
        $('ed-title').textContent = m.title;
        $('ed-node').textContent = m.node;
        $('ed-epoch').textContent = m.epoch;
        $('ed-user-pill').style.borderColor = m.color;
        ta.readOnly = !(role === 'owner' || role === 'editor');
        banner(ta.readOnly ? 'warn' : '', ta.readOnly ? `You are a <b>${esc(role)}</b> on this doc — read-only (ACL checked on every op, not just in the UI).` : '');
        if (m.mode === 'full') {
          client.load(m.text, m.rev);
          setTextarea(client.text, 0, 0);
        } else {
          const sel = [ta.selectionStart, ta.selectionEnd];
          client.resync(m.ops);
          if (ta.value !== client.text) setTextarea(client.text, sel[0], sel[1]);
          logFrame('sys', `resynced from rev ${m.fromRev}: ${m.ops.length} missed op(s) folded in, pending op resent with the same seq`);
        }
        setConn('good', `live on ${m.node}`);
        sendPresence(true);
        break;
      }
      case 'ack':
      case 'op':
        if (m.t === 'op' && m.sid && remotes.has(m.sid)) remotes.get(m.sid).typing = Date.now();
        client.receive(m);
        break;
      case 'presence':
        if (m.gone) remotes.delete(m.sid);
        else {
          const r = remotes.get(m.sid) || {};
          remotes.set(m.sid, { ...r, user: m.user, color: m.color, pos: Math.min(m.pos, client.text.length), anchor: Math.min(m.anchor, client.text.length), kind: m.kind });
        }
        renderOverlay();
        renderPeople();
        break;
      case 'wait':
        setConn('warn', 'waiting for an owner…');
        banner('warn', `⏳ ${esc(m.reason)}`);
        break;
      case 'verdict':
        verdict = m;
        renderVerdict();
        break;
      case 'error':
        if (m.code === 'forbidden') banner('bad', `⛔ ${esc(m.message)}`);
        else if (m.code !== 'not_ready') banner('bad', `error ${esc(m.code)}: ${esc(m.message || '')}`);
        break;
      default:
    }
    if (m.t === 'opened' && !ta.readOnly) banner('', '');
  }

  /* ───────── local edits → ops ───────── */
  ta.addEventListener('compositionstart', () => (composing = true));
  ta.addEventListener('compositionend', () => {
    composing = false;
    onInput();
  });
  ta.addEventListener('input', () => {
    if (!composing) onInput();
  });
  function onInput() {
    const now = ta.value;
    if (now === prevText) return;
    if (mode === 's0') {
      prevText = now;
      s0.dirty = true;
      $('ed-s0-msg').textContent = 'unsaved changes (only in this tab)';
      return;
    }
    const op = OT.diff(prevText, now, ta.selectionEnd);
    prevText = now;
    client.applyLocal(op); // local echo already happened (the textarea shows it): 0 ms
    for (const r of remotes.values()) {
      r.pos = OT.transformCursor(r.pos, op, false);
      r.anchor = OT.transformCursor(r.anchor, op, false);
    }
    renderOverlay();
    sendPresence();
  }

  function setTextarea(text, s, e) {
    ta.value = text;
    prevText = text;
    try {
      ta.setSelectionRange(Math.min(s, text.length), Math.min(e, text.length));
    } catch (_) {
      /* not focused */
    }
    renderOverlay();
  }

  function applyRemoteToTextarea(op) {
    const s = OT.transformCursor(ta.selectionStart, op, false);
    const e = OT.transformCursor(ta.selectionEnd, op, false);
    const st = ta.scrollTop;
    ta.value = client.text;
    prevText = client.text;
    ta.setSelectionRange(s, e);
    ta.scrollTop = st;
  }

  /* ───────── presence (throttled ≤ 10/s, never stored) ───────── */
  let presTimer = null;
  let lastPres = '';
  function sendPresence(force) {
    if (presTimer && !force) return;
    presTimer = setTimeout(() => {
      presTimer = null;
      const key = ta.selectionStart + ':' + ta.selectionEnd;
      if (!force && key === lastPres) return;
      lastPres = key;
      netSend({ t: 'presence', pos: ta.selectionEnd, anchor: ta.selectionStart });
    }, force ? 0 : 100);
  }
  ['keyup', 'mouseup', 'select', 'focus'].forEach((ev) => ta.addEventListener(ev, () => sendPresence()));
  document.addEventListener('selectionchange', () => document.activeElement === ta && sendPresence());

  /* ───────── overlay with remote cursors & selections ───────── */
  function renderOverlay() {
    overlay.style.width = ta.clientWidth + 'px';
    if (mode !== 's1' || !remotes.size) {
      overlay.innerHTML = '';
      return;
    }
    const text = ta.value;
    const marks = [];
    for (const [sid, r] of remotes) {
      const pos = Math.max(0, Math.min(r.pos, text.length));
      const anchor = Math.max(0, Math.min(r.anchor, text.length));
      marks.push({ at: pos, kind: 'caret', r, sid });
      if (anchor !== pos) {
        marks.push({ at: Math.min(anchor, pos), kind: 'selStart', r, sid });
        marks.push({ at: Math.max(anchor, pos), kind: 'selEnd', r, sid });
      }
    }
    marks.sort((a, b) => a.at - b.at || (a.kind === 'selEnd' ? -1 : 1));
    let html = '';
    let last = 0;
    const open = new Set();
    const seg = (s) => {
      if (!s) return '';
      const sel = [...open];
      const content = esc(s);
      return sel.length ? `<span class="rsel" style="background:${sel[sel.length - 1].color}33">${content}</span>` : content;
    };
    for (const mk of marks) {
      html += seg(text.slice(last, mk.at));
      last = mk.at;
      if (mk.kind === 'selStart') open.add(mk.r);
      else if (mk.kind === 'selEnd') open.delete(mk.r);
      else html += `<span class="rc" style="border-color:${mk.r.color}"><span class="rc-label" style="background:${mk.r.color}">${esc(mk.r.user)}${mk.r.kind === 'bot' ? ' 🤖' : ''}</span></span>`;
    }
    html += seg(text.slice(last)) + '\n';
    overlay.innerHTML = html;
    overlay.scrollTop = ta.scrollTop;
  }
  ta.addEventListener('scroll', () => (overlay.scrollTop = ta.scrollTop));
  window.addEventListener('resize', renderOverlay);

  function renderPeople() {
    const el = $('ed-people');
    const list = [`<span class="pill" style="border-color:${myColor}"><i style="background:${myColor}"></i>${esc(USER)} (you)</span>`];
    for (const r of remotes.values()) list.push(`<span class="pill" style="border-color:${r.color}"><i style="background:${r.color}"></i>${esc(r.user)}${r.kind === 'bot' ? ' 🤖' : ''}</span>`);
    el.innerHTML = list.join('');
  }

  /* ───────── side panels ───────── */
  function renderState() {
    const st = client.state;
    $('ed-st-sync').classList.toggle('on', st === 'Synchronized');
    $('ed-st-ac').classList.toggle('on', st === 'AwaitingConfirm');
    $('ed-st-ab').classList.toggle('on', st === 'AwaitingWithBuffer');
    const o = client.outstanding;
    $('ed-outstanding').textContent = o ? `seq ${o.seq} · ${OT.show(o.op)}${o.sends > 1 ? ` · sent ×${o.sends}` : ''}` : '—';
    $('ed-buffer').textContent = client.buffer ? OT.show(client.buffer) : '—';
    $('ed-stash').textContent = client.stash.size ? `${client.stash.size} (waiting for rev ${client.rev + 1})` : '0';
    $('ed-rev').textContent = client.rev;
    const s = client.stats;
    $('ed-sent').textContent = `${s.sent} / ${s.acked}`;
    $('ed-retries').textContent = `${s.retries} · ${s.dupAcks}`;
    $('ed-remote').textContent = `${s.remote} (${s.transforms} transforms)`;
    $('ed-rtt').textContent = lastRtt === null ? '—' : `${Math.round(lastRtt)} ms`;
  }
  function renderVerdict() {
    const el = $('ed-verdict');
    if (!verdict) return;
    el.className = 'pill ' + (verdict.ok ? 'good' : 'bad');
    el.innerHTML = verdict.ok ? `converged ✓ <span class="mono">@${verdict.rev} ${verdict.got}</span>` : `diverged ✗ <span class="mono">@${verdict.rev}</span>`;
  }
  function setConn(kind, text) {
    $('ed-dot').className = 'dot ' + kind;
    $('ed-conn').className = 'pill ' + kind;
    $('ed-conn-text').textContent = text;
  }
  function banner(kind, html) {
    $('ed-banner').innerHTML = kind && html ? `<div class="banner ${kind}">${html}</div>` : '';
  }

  const NOISE = new Set(['presence', 'check', 'verdict', 'pong', 'ping']);
  function logFrame(dir, m) {
    if (dir === 'up') frames.up++;
    if (dir === 'down') frames.down++;
    $('ed-frames-n').textContent = `${frames.up} / ${frames.down}`;
    if (dir !== 'sys' && $('ed-hide-noise').checked && NOISE.has(m.t)) return;
    const el = $('ed-frames');
    const d = document.createElement('div');
    d.className = dir;
    const t = new Date().toTimeString().slice(3, 8);
    let s;
    if (dir === 'sys') s = `— ${m}`;
    else {
      const c = { ...m };
      if (c.text && c.text.length > 40) c.text = c.text.slice(0, 38) + '…';
      if (c.ops) c.ops = `[${c.ops.length} ops]`;
      s = (dir === 'up' ? '↑ ' : '↓ ') + JSON.stringify(c);
      if (s.length > 220) s = s.slice(0, 218) + '…';
    }
    d.textContent = `${t} ${s}`;
    el.appendChild(d);
    while (el.children.length > 150) el.firstChild.remove();
    el.scrollTop = el.scrollHeight;
  }

  /* ───────── controls ───────── */
  $('ed-lat').addEventListener('input', (e) => {
    latency = Number(e.target.value);
    $('ed-lat-v').textContent = latency + ' ms';
    client.ackTimeoutMs = Math.max(2000, latency * 2 + 1500);
  });
  $('ed-offline').addEventListener('click', () => {
    offline = !offline;
    const b = $('ed-offline');
    b.classList.toggle('on', offline);
    b.textContent = offline ? '📶 Go online (rebase & resend)' : '✈️ Go offline';
    if (offline) {
      if (ws) {
        const sock = ws;
        ws = null;
        sock.close(1000, 'offline');
      }
      client.disconnected();
      remotes.clear();
      renderOverlay();
      renderPeople();
      setConn('warn', 'offline — edits queue locally');
      banner('info', '✈️ Offline: keep typing. Your edits compose into one buffered op; on reconnect you resync from rev ' + client.rev + ' and rebase them over everything you missed.');
    } else {
      banner('', '');
      reconnects++;
      connect();
    }
  });
  $('ed-another').addEventListener('click', () => {
    window.open(`editor.html?doc=${encodeURIComponent(DOC)}&user=${encodeURIComponent(nextSel.value)}`, '_blank');
  });

  /* ───────── Stage 0: Save button, last writer wins ───────── */
  const s0 = { version: null, dirty: false, auto: null };
  async function s0load() {
    const r = await fetch(`${API}/docs/${encodeURIComponent(DOC)}/content`);
    const row = await r.json();
    s0.version = row.version;
    s0.dirty = false;
    setTextarea(row.content, 0, 0);
    $('ed-s0-ver').textContent = 'v' + row.version;
    $('ed-s0-msg').innerHTML = `loaded v${row.version} (last saved by ${esc(row.updated_by)}) — other tabs' edits appear only when you reload`;
  }
  async function s0save() {
    const body = { content: ta.value, baseVersion: s0.version, user: USER, check: $('ed-s0-check').checked };
    const r = await fetch(`${API}/docs/${encodeURIComponent(DOC)}/content`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json();
    if (r.status === 409) {
      $('ed-s0-msg').innerHTML = `<span class="warn">409 conflict: ${esc(j.message)}. Reload to see it — and lose your edits.</span>`;
      return;
    }
    s0.version = j.version;
    s0.dirty = false;
    $('ed-s0-ver').textContent = 'v' + j.version;
    $('ed-s0-msg').innerHTML = j.clobbered
      ? `<span class="bad">Saved v${j.version} — but you were editing an old copy: ${j.lostVersions} newer save(s) by others were silently overwritten (last writer wins).</span>`
      : `<span class="good">saved v${j.version}: ${ta.value.length} chars sent for a small edit</span>`;
  }
  $('ed-s0-save').addEventListener('click', s0save);
  $('ed-s0-reload').addEventListener('click', s0load);
  $('ed-s0-auto').addEventListener('change', (e) => {
    clearInterval(s0.auto);
    if (e.target.checked) s0.auto = setInterval(() => s0.dirty && s0save(), 5000);
  });

  function setMode(m) {
    if (m === mode) return;
    mode = m;
    $('ed-mode-s0').classList.toggle('sel', m === 's0');
    $('ed-mode-s1').classList.toggle('sel', m === 's1');
    $('ed-wrap').classList.toggle('s0', m === 's0');
    document.body.classList.toggle('s0', m === 's0');
    $('ed-ot-panel').style.opacity = m === 's0' ? 0.35 : 1;
    if (m === 's0') {
      if (ws) {
        const sock = ws;
        ws = null;
        sock.close(1000, 'stage 0 mode');
      }
      client.disconnected();
      client.rev = 0;
      remotes.clear();
      renderPeople();
      setConn('warn', 'S0: no live connection');
      ta.readOnly = false;
      banner('warn', '<b>Stage 0</b>: no ops, no WebSocket. <b>Save</b> PUTs the whole document; the server does <span class="mono">UPDATE s0_documents SET content = ?</span>. Edit in two tabs, save both → the later save silently wins.');
      s0load();
    } else {
      clearInterval(s0.auto);
      $('ed-s0-auto').checked = false;
      banner('', '');
      connect(); // full open: S1 text is separate from the S0 table
    }
  }
  $('ed-mode-s0').addEventListener('click', () => setMode('s0'));
  $('ed-mode-s1').addEventListener('click', () => setMode('s1'));

  /* ───────── timers: retries, checksum reports, UI refresh ───────── */
  setInterval(() => {
    if (mode === 's1') client.tick(Date.now());
    renderState();
  }, 250);
  setInterval(() => {
    if (mode === 's1' && client.ready && ws) netSend({ t: 'check', rev: client.rev, sum: client.serverChecksum() });
  }, 2000);

  // test hook (used by the e2e script)
  window.__ed = { client, get mode() { return mode; }, setLatency: (ms) => { $('ed-lat').value = ms; $('ed-lat').dispatchEvent(new Event('input')); }, text: () => ta.value };

  renderPeople();
  renderState();
  connect();
})();
