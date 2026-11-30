/* Module 11 — Real-time sync & presence: transports, heartbeats, reconnects, fan-out, hot docs, backpressure */
(function () {
  const { c, sim } = CA;

  const CODE = {
    protocol: `
// One logical protocol, three possible transports (WebSocket | long-poll | SSE+POST).
// Client → server
{ "t":"open",     "doc":"d123", "rev":4180, "client_id":"c-7f3a", "token":"…" }       // rev = last rev I have
{ "t":"op",       "doc":"d123", "base_rev":4182, "client_id":"c-7f3a", "seq":57,
                  "op":[{"r":120},{"i":"hello"}] }
{ "t":"presence", "doc":"d123", "sel":{"anchor":125,"head":125}, "rev":4182 }          // ephemeral, coalesced
{ "t":"ping" }                                                                          // app-level heartbeat (optional)

// Server → client
{ "t":"ack",      "seq":57, "rev":4183 }                    // your op is durable at rev 4183
{ "t":"ops",      "from":4183, "ops":[ {...}, {...} ] }     // others' ops, already in server order (batched)
{ "t":"presence", "users":{ "u42":{"sel":{"anchor":130,"head":134},"color":"#e91e63","rev":4184} } }
{ "t":"resync",   "mode":"delta", "from":4180, "ops":[…] }  // after reconnect: ops since your rev
{ "t":"resync",   "mode":"snapshot", "rev":9100, "doc":{…}} // you were too far behind (> ~5K ops)
{ "t":"redirect", "gateway":"gw-eu-17", "reason":"doc moved" }
{ "t":"error",    "code":"PERMISSION_DENIED" | "DOC_GONE" | "RATE_LIMITED", "retry_after_ms":3000 }`,

    jsClient: `
// Browser side: one connection per tab, multiplexing every open doc.
class DocChannel {
  constructor(url, docId) {
    this.url = url; this.docId = docId;
    this.attempt = 0; this.lastRev = 0; this.lastSeen = Date.now();
    this.pending = [];          // ops sent but not acked (Jupiter "awaiting ack")
    this.connect();
  }
  connect() {
    const ws = (this.ws = new WebSocket(this.url));
    ws.onopen = () => {
      this.attempt = 0;
      // Resume, don't restart: tell the server the last rev we have.
      ws.send(JSON.stringify({ t: 'open', doc: this.docId, rev: this.lastRev, client_id: CLIENT_ID }));
      // Re-send unacked ops with the SAME client_seq → server dedupes via UNIQUE(doc_id, client_id, client_seq).
      for (const p of this.pending) ws.send(JSON.stringify(p));
    };
    ws.onmessage = (e) => { this.lastSeen = Date.now(); this.handle(JSON.parse(e.data)); };
    ws.onclose = () => this.scheduleReconnect();
    // Dead-peer detection: if nothing (not even a server ping) for 45 s, assume the socket is a zombie.
    clearInterval(this.watchdog);
    this.watchdog = setInterval(() => {
      if (Date.now() - this.lastSeen > 45000) ws.close(4000, 'heartbeat timeout');
    }, 5000);
  }
  scheduleReconnect() {
    // Exponential backoff with FULL jitter: sleep = random(0, min(cap, base * 2^attempt)).
    const base = 500, cap = 30000;
    const ceil = Math.min(cap, base * 2 ** this.attempt++);
    const delay = this.retryAfter || Math.random() * ceil;   // server hint wins (Retry-After / GOAWAY)
    this.retryAfter = 0;
    setTimeout(() => (navigator.onLine ? this.connect() : this.scheduleReconnect()), delay);
  }
  handle(m) {
    if (m.t === 'ops' || m.t === 'resync') { /* transform pending against them, apply, lastRev = m.rev */ }
    if (m.t === 'error' && m.retry_after_ms) this.retryAfter = m.retry_after_ms;
  }
}`,

    goGateway: `
// Edge gateway: owns sockets, NOT documents. One goroutine pair per connection,
// a bounded send queue, and a policy for slow consumers.
type Conn struct {
	ws       *websocket.Conn
	send     chan Frame        // bounded: 256 frames
	presence map[string]Frame  // latest cursor per user — coalesced, overwritten in place
	mu       sync.Mutex
	lastRev  int64
}

const (
	pingEvery   = 25 * time.Second // < every LB / NAT idle timeout on the path (often 60 s)
	pongTimeout = 45 * time.Second
	maxLag      = 5 * time.Second  // older than this → cheaper to resync than to drain
)

// Called by the fan-out path. MUST NOT block: the caller serves thousands of sockets.
func (c *Conn) Enqueue(f Frame) {
	if f.Kind == Presence {               // ephemeral: keep only the newest per user
		c.mu.Lock(); c.presence[f.User] = f; c.mu.Unlock()
		return
	}
	select {
	case c.send <- f:
	default:                              // queue full = slow consumer
		metrics.SlowConsumer.Inc()
		c.ws.WriteControl(websocket.CloseMessage,
			websocket.FormatCloseMessage(4008, "lagging: resync from rev"), time.Now().Add(time.Second))
		c.ws.Close()                      // client reconnects with lastRev → delta resync from the op log
	}
}

func (c *Conn) writer() {
	ping := time.NewTicker(pingEvery)
	flush := time.NewTicker(100 * time.Millisecond) // presence flush ≤ 10/s
	defer ping.Stop(); defer flush.Stop()
	for {
		select {
		case f := <-c.send:
			if time.Since(f.CommittedAt) > maxLag { c.ws.Close(); return }
			c.ws.SetWriteDeadline(time.Now().Add(10 * time.Second))
			if err := c.ws.WritePreparedMessage(f.Prepared); err != nil { return } // encoded ONCE per op
		case <-flush.C:
			c.flushPresence()
		case <-ping.C:
			c.ws.WriteControl(websocket.PingMessage, nil, time.Now().Add(5*time.Second))
		}
	}
}`,

    javaFanout: `
// Doc session server (OT owner) → broadcast tier. The owner sends ONE message per gateway,
// never one per socket. Gateways hold the subscriber lists for their own sockets.
final class DocBroadcaster {
  private final Map<String, GatewayLink> gatewaysWithSubscribers = new ConcurrentHashMap<>();

  void onCommitted(String docId, long rev, byte[] encodedOp) {
    // 1 encode, N_gateways writes (≈ 40 in a region), not N_sockets (≈ 50 000 for a hot doc).
    Frame f = Frame.ops(docId, rev, encodedOp);
    for (GatewayLink g : gatewaysWithSubscribers.values()) {
      if (!g.offer(f)) {                       // gateway link congested
        g.markLagging(docId, rev);             // gateway will resync its sockets from rev
      }
    }
  }

  // Viewers are batched (e.g. 500 ms) at the gateway; editors get every op immediately.
  // Presence for viewers is aggregated ("1,204 viewing") instead of per-cursor.
}`,

    redisPresence: `
# Presence is EPHEMERAL state: TTL'd, never written to the op log or SQL.
HSET presence:{d123} sess:9f1 '{"u":42,"sel":[125,125],"rev":4182,"color":"#e91e63","ts":1730000000}'
HPEXPIRE presence:{d123} 30000 FIELDS 1 sess:9f1        # Redis 7.4+: per-field TTL (older: sweep by ts)
PEXPIRE  presence:{d123} 30000                          # whole hash dies 30 s after the last update
HGETALL  presence:{d123}                                # late joiner: who is here right now?
PUBLISH  presence-ch:{d123} '{"sess":"9f1","sel":[125,125]}'   # S2: cross-server fan-out
# S4+: presence lives in the doc session server's memory (it already sees every cursor);
#      Redis only for "who is online in this doc" lookups and for recovery after failover.`,

    nginx: `
# L7 proxy in front of the gateways — the four settings that bite real-time apps.
map $http_upgrade $connection_upgrade { default upgrade; '' close; }
server {
  location /channel {                      # WebSocket
    proxy_pass http://gateways;
    proxy_http_version 1.1;                # Upgrade needs HTTP/1.1
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_read_timeout 75s;                # > client ping interval (25 s) × 2, or idle sockets get cut
  }
  location /events {                       # SSE downstream
    proxy_pass http://gateways;
    proxy_buffering off;                   # or the server sends 'X-Accel-Buffering: no'
    proxy_read_timeout 1h;
  }
}`,

    pyStorm: `
# Server-side admission for reconnect storms: token bucket per gateway + Retry-After.
# Rejecting is ~50x cheaper than a TLS handshake + auth + resync, so shed EARLY.
import time

class Admission:
    def __init__(self, rate_per_s: float, burst: float):
        self.rate, self.burst = rate_per_s, burst
        self.tokens, self.t = burst, time.monotonic()

    def try_admit(self) -> tuple[bool, int]:
        now = time.monotonic()
        self.tokens = min(self.burst, self.tokens + (now - self.t) * self.rate)
        self.t = now
        if self.tokens >= 1:
            self.tokens -= 1
            return True, 0
        backlog = -self.tokens + 1                 # how far behind we are
        self.tokens -= 1                           # reserve a future slot for this client
        retry_ms = int(backlog / self.rate * 1000) # spread clients over the backlog window
        return False, retry_ms                     # → HTTP 503 + Retry-After / WS close 1013 + hint`,

    sqlResync: `
-- Reconnect resync: "give me everything after rev 4180" — S1/S2 Postgres
SELECT rev, author_id, op
FROM   doc_operations
WHERE  doc_id = $1 AND rev > $2           -- PK (doc_id, rev) → one index range scan
ORDER  BY rev
LIMIT  5001;                              -- > 5 000 behind? send a snapshot instead

-- S3+: Bigtable range scan on the same key shape
--   start = "d123#00000000000000004181"   end = "d123#99999999999999999999"   limit 5001`,
  };

  CA.register({
    id: 'realtime-sync-presence',
    section: 'core',
    order: 110,
    title: 'Real-time Sync, Presence & Fan-out',
    level: 'Expert',
    minutes: 40,
    labs: 4,
    tags: ['websocket', 'long-poll', 'sse', 'heartbeat', 'reconnect', 'fan-out', 'presence', 'backpressure', 'hot-docs'],
    summary: 'How a keystroke reaches 50,000 screens in < 300 ms: transports, heartbeats, resync after reconnect, broadcast tiers for hot docs, coalesced cursors and what to do with the one slow client.',
    render(root, ctx) {
      const H1 = `
<style>
  .m-realtime-sync-presence .rs-row { display:flex; flex-wrap:wrap; gap:10px 18px; align-items:center; }
  .m-realtime-sync-presence .rs-row label { display:inline-flex; gap:6px; align-items:center; font-size:13px; }
  .m-realtime-sync-presence canvas.rs-tall { height:330px; }
  .m-realtime-sync-presence canvas.rs-mid { height:240px; }
  .m-realtime-sync-presence .rs-legend { display:flex; flex-wrap:wrap; gap:14px; font-size:12px; color:var(--muted); margin:6px 0; }
  .m-realtime-sync-presence .rs-legend i { display:inline-block; width:14px; height:3px; margin-right:6px; vertical-align:middle; border-radius:2px; }
  .m-realtime-sync-presence .rs-verdict { margin-top:10px; padding:10px 12px; border-radius:8px; border:1px solid var(--border); background:var(--bg2); font-size:13.5px; }
  .m-realtime-sync-presence .rs-verdict.bad { border-color:var(--bad); background:#ef444414; }
  .m-realtime-sync-presence .rs-verdict.good { border-color:var(--good); background:#22c55e12; }
  .m-realtime-sync-presence .rs-verdict.warn { border-color:var(--warn); background:#eab30812; }
  .m-realtime-sync-presence .rs-tbl td, .m-realtime-sync-presence .rs-tbl th { font-size:12.5px; }
  .m-realtime-sync-presence .rs-topo { width:100%; height:250px; display:block; background:#070b16; border:1px solid var(--border); border-radius:8px; }
  .m-realtime-sync-presence .rs-topo text { font-family: var(--mono); font-size:11px; fill:#cbd5e1; }
  .m-realtime-sync-presence .rs-flow { stroke-dasharray:6 6; animation: rs-dash 1s linear infinite; }
  @keyframes rs-dash { to { stroke-dashoffset:-12; } }
  .m-realtime-sync-presence .rs-chip { display:inline-block; padding:2px 8px; border-radius:999px; font-size:11.5px; border:1px solid var(--border); background:var(--bg2); margin:2px 4px 2px 0; }
  .m-realtime-sync-presence .rs-chip.on { border-color:var(--accent); color:var(--accent); }
  .m-realtime-sync-presence .rs-mini { font-size:12px; color:var(--muted); }
  .m-realtime-sync-presence .rs-cols { display:grid; grid-template-columns: 1fr 1fr; gap:14px; }
  @media (max-width: 900px) { .m-realtime-sync-presence .rs-cols { grid-template-columns: 1fr; } }
</style>

<h2>1. Why "real-time" is its own system</h2>
<p>The OT engine (<a href="#/operational-transformation">module 9</a>) decides <b>what</b> the document becomes. This module is about <b>getting bytes to screens</b>:
which pipe, how to notice it broke, how to resume without losing an op, and how to send one keystroke to 50,000 viewers without melting the owner.</p>
${c.stats([
  { label: 'Collaborator sees keystroke (p50, same region)', value: '< 100 ms', tone: 'good' },
  { label: 'Cross-continent p99', value: '< 300 ms', tone: 'good' },
  { label: 'Open sockets at S4 (≈ 3 × 3 M editors)', value: '~10 M', tone: 'warn' },
  { label: 'Heartbeats/s at S4 (10 M ÷ 25 s)', value: '400 K/s' },
  { label: 'Hot doc viewers', value: '10 K – 50 K', tone: 'bad' },
])}
${c.table(['Stage', 'Concurrent editors', 'Open sockets (≈ 3× editors: idle tabs + viewers)', 'Op msgs/s in', 'Deliveries/s out (≈ 2.5× in: ack + others)', 'Who holds the sockets'], [
  ['S0', '10', '0 — HTTP PUT on save', '~2 saves/s', '—', 'no push at all; "reload to see changes"'],
  ['S1', '500', '~1.5 K', '1 K', '~2.5 K', '1 app server (WebSocket + OT in one process)'],
  ['S2', '20 K', '~60 K', '30 K', '~75 K', '8 collab servers, ~7.5 K sockets each, sticky by doc owner'],
  ['S3', '300 K', '~1 M', '400 K', '~1 M', '~40 collab servers; sockets and OT still on the same boxes'],
  ['S4', '3 M', '~10 M', '4 M', '~10 M + presence', '<b>edge gateways</b> (500 K–1 M sockets each) ≠ doc session servers; broadcast tier'],
  ['S5', '15 M', '~50 M', '15 M', '~40 M + presence', 'gateways in every region/PoP, forward to the doc\'s home region'],
])}
${c.callout('key', 'The three numbers that drive every decision', `
<ul>
<li><b>Sockets</b> are a memory problem: ~20 KB/socket (kernel buffers + TLS + app state) → 1 M sockets ≈ 20 GB RAM per gateway.</li>
<li><b>Fan-out</b> is a CPU/egress problem: deliveries = ops × recipients. One op in a 50 K-viewer doc = 50 K writes.</li>
<li><b>Reconnects</b> are a correlated-failure problem: one gateway dying = 500 K clients knocking at once.</li>
</ul>`)}

<h2>2. Mock interview: "How does my keystroke reach you?"</h2>
${c.dialogue([
  { who: 'i', text: 'You said the server pushes ops to collaborators. How exactly? Walk me through the pipe.' },
  { who: 'bad', text: 'We use WebSockets. The server broadcasts each op to everyone in the doc.' },
  { who: 'note', text: 'True but shallow: no failure handling, no resume, no cost model. The interviewer will now attack each gap.' },
  { who: 'c', text: 'Each tab opens <b>one</b> multiplexed WebSocket to an edge gateway (fallback: long-poll — Google\'s BrowserChannel exists precisely because proxies break WebSockets). The gateway authenticates once, then routes <code>open(doc, rev)</code> to the doc\'s session server by the routing table. My op goes up with <code>client_id, seq, base_rev</code>; the owner transforms, commits durably, assigns <code>rev</code>, acks me and publishes the committed op to every gateway that has subscribers; gateways write to their local sockets. Same-region that is ~2 network hops + a quorum write ≈ 40–80 ms.' },
  { who: 'i', text: 'The socket silently dies — a NAT box dropped it. Neither side got a FIN. Now what?' },
  { who: 'c', text: 'Heartbeats. Gateway pings every 25 s — below the typical 60 s idle timeout of LBs and NATs, so the ping itself keeps the path alive. If the client hears nothing for ~45 s it assumes a zombie and reconnects. Typing is the faster detector: an op without an ack in ~5 s triggers a reconnect immediately, and the UI shows "Trying to connect…" while edits keep applying locally.' },
  { who: 'i', text: 'It reconnects. How do you not lose or duplicate ops?' },
  { who: 'c', text: 'Resume, don\'t restart. The client sends <code>open(doc, lastRev)</code> and re-sends unacked ops with the <b>same</b> <code>client_seq</code>. The server answers with ops since <code>lastRev</code> — a range scan on <code>(doc_id, rev)</code> — or a snapshot if I\'m more than ~5 K ops behind. Duplicates are rejected by <code>UNIQUE(doc_id, client_id, client_seq)</code> and answered with the original ack, so a retry after a lost ack is safe.' },
  { who: 'i', text: 'A gateway with 800 K sockets crashes. What happens in the next 10 seconds?' },
  { who: 'bad', text: 'They all reconnect to the other gateways, which have spare capacity.' },
  { who: 'good', text: 'The staff answer notices that "spare capacity" is measured in <i>steady-state sockets</i>, not in <i>new TLS handshakes per second</i> — and that 800 K resyncs also hit the op log.' },
  { who: 'c', text: 'Without care, 800 K TLS handshakes + auth + resync land in the same second: handshakes time out, clients retry, and the healthy gateways go down too. So: exponential backoff with full jitter on the client; admission control with <code>Retry-After</code> on the gateways (rejecting is ~50× cheaper than accepting); TLS session resumption; and for planned restarts a drain that tells clients to reconnect spread over 30–60 s. The lab below shows the difference — minutes of brownout vs a smooth ramp.' },
  { who: 'i', text: 'A celebrity doc: 40 K people watching, 5 editors. Your session server sends every op 40 K times?' },
  { who: 'c', text: 'No. The owner encodes each op once and sends it to each <i>gateway</i> that has subscribers — ~40 messages, not 40 K. Gateways fan out locally. Viewers get ops batched every ~500 ms and presence as an aggregate count; only editors get every cursor. Beyond ~100 editors new joiners are viewers by product rule. And if one viewer is on hotel Wi-Fi, its queue is bounded — I drop its presence, compose its pending ops, and past ~5 s of lag I disconnect it and let it resync. Never block the owner on a slow socket.' },
  { who: 'i', text: 'Why are cursors not just ops in the op log?' },
  { who: 'c', text: 'They are ephemeral and 10× more frequent than edits. Persisting them would multiply op-log writes for zero durability value, and they\'d pollute version history. Presence lives in memory (S4: the session server; S2: a Redis hash with TTL), coalesced to ≤ 10/s/user, tagged with the rev it refers to so receivers can transform the cursor through ops they haven\'t seen yet.' },
], 'Deep dive — the real-time pipe')}

<h2>3. Transports: WebSocket vs long-poll vs SSE</h2>
<p>All three carry the same protocol. They differ in <b>latency when the pipe is idle-then-busy</b>, <b>bytes per message</b> and <b>what middleboxes do to them</b>.</p>
${c.code(CODE.protocol, { lang: 'json', title: 'The logical protocol (transport-independent)' })}
${c.table(['', 'WebSocket', 'Long-poll (BrowserChannel-style)', 'SSE down + POST up'], [
  ['Direction', 'full duplex, 1 TCP/TLS conn', 'hanging GET down + POSTs up', 'stream down (text/event-stream), POSTs up'],
  ['Per-message overhead', '2 B (server→client), 6 B (client→server, masked)', '~700 B headers per poll cycle (HTTP/1.1), ~60 B with HTTP/2 HPACK', '~20 B (<code>id:</code>/<code>data:</code>) down; POST headers up'],
  ['Latency after an idle gap', 'one-way delay', 'one-way delay — but events during the re-poll gap wait a full RTT', 'one-way delay'],
  ['Breaks when', 'proxy strips <code>Upgrade</code>, idle timeouts, some corporate AV', 'almost never (it is "just HTTP")', 'buffering proxies hold the stream; HTTP/1.1 6-conn-per-host limit'],
  ['Resume', 'app-level (<code>open(doc, rev)</code>)', 'app-level (ack\'d array ids)', 'built-in <code>Last-Event-ID</code> header (→ map to rev!)'],
  ['Use it for', 'default', 'fallback when WS fails within ~3 s', 'read-mostly viewers, simple infra'],
])}
${c.lab('Transport comparison — message timelines & overhead', 'The same 6 seconds of collaboration (others\' ops arriving at the server for you, plus your own typing) carried over three transports. Each lane: top line = server, bottom line = your browser. <b>Solid arrows</b> = ops pushed down, <b>thin arrows</b> = your ops going up, <b>dotted</b> = long-poll re-requests. Change the RTT, add a buffering corporate proxy, or switch HTTP/2 on, then <b>Replay</b>.', `
<div class="controls rs-row">
  <label>RTT <input type="range" id="rs-tr-rtt" min="20" max="400" step="10" value="120"><span class="control-val" id="rs-tr-rtt-v">120 ms</span></label>
  <label>Others' op msgs/s <input type="range" id="rs-tr-rate" min="1" max="12" step="1" value="4"><span class="control-val" id="rs-tr-rate-v">4/s</span></label>
  <label>My typing (op msgs/s) <input type="range" id="rs-tr-up" min="0" max="5" step="1" value="2"><span class="control-val" id="rs-tr-up-v">2/s</span></label>
  <label><input type="checkbox" id="rs-tr-h2"> HTTP/2 (HPACK headers)</label>
  <label><input type="checkbox" id="rs-tr-proxy"> Buffering corporate proxy</label>
  <button class="btn btn-primary btn-sm" id="rs-tr-run">▶ Replay</button>
</div>
<canvas id="rs-tr-canvas" class="rs-tall"></canvas>
<div class="rs-legend"><span><i style="background:#60a5fa"></i>WebSocket</span><span><i style="background:#f97316"></i>Long-poll</span><span><i style="background:#22c55e"></i>SSE + POST</span><span><i style="background:#94a3b8"></i>your ops (up)</span><span><i style="background:#ef4444;height:5px"></i>op waiting at server (no open poll / proxy buffer)</span></div>
<div id="rs-tr-table"></div>
<div id="rs-tr-verdict" class="rs-verdict"></div>`)}
${c.details('Why Google built BrowserChannel (and why you still need a fallback in 2026)', `
<p>Google Docs shipped real-time collaboration in 2010 over <b>BrowserChannel</b>: a long-poll/streaming-HTTP channel with its own acking of "array ids" — because WebSockets were not universally available and corporate proxies mangled anything that wasn't plain HTTP. Modern Docs uses WebChannel (its successor) which can ride on WebSockets or HTTP streaming.</p>
<ul>
<li><b>Detection rule:</b> try WebSocket; if the handshake doesn't complete in ~3 s or the first message never arrives, fall back to streaming HTTP, then long-poll. Remember the decision per network (e.g. in <code>localStorage</code> keyed by a network hint) so the next open doesn't pay 3 s again.</li>
<li><b>HTTP/2 changes the maths:</b> HPACK compresses repeated headers to tens of bytes and all streams share one TCP connection, so POST-per-op upstream is no longer expensive. HTTP/3/QUIC removes head-of-line blocking across streams and survives Wi-Fi → LTE IP changes (connection migration).</li>
<li><b>SSE + POST</b> is underrated for viewers: one-way, auto-reconnect, <code>Last-Event-ID</code> = rev, works through CDNs that understand streaming.</li>
</ul>`)}
${c.code(CODE.nginx, { lang: 'conf', title: 'nginx: the settings that silently break real-time' })}

<h2>4. Connection lifecycle: open, heartbeat, detect, resume</h2>
${c.steps([
  { title: 'Connect (once per tab, not per doc)', html: 'TLS to the nearest edge gateway (anycast / GeoDNS). Auth cookie/token checked once → <code>session:{sid}</code>. One socket multiplexes every doc the tab has open; each frame carries <code>doc</code>.' },
  { title: 'open(doc, rev)', html: 'Gateway looks up <code>doc_routes</code> (S4) or <code>doc:owner:{doc_id}</code> (S2 Redis) → forwards to the owner. Owner checks ACL (cached Zanzibar check), registers the subscriber (gateway, socket), replies with ops since <code>rev</code> or a snapshot.' },
  { title: 'Steady state', html: 'Ops up/down, acks, presence (coalesced). Gateway sends a WebSocket <b>ping every 25 s</b>; the browser answers pong automatically. Application-level watchdog: nothing received for 45 s → reconnect.' },
  { title: 'Failure detected', html: 'Three detectors, fastest wins: TCP RST/close (instant), <b>op not acked in 5 s</b> (fast, only while typing), heartbeat timeout (45 s, catches idle zombies). Also <code>navigator.onLine</code>/network-change events to skip waiting.' },
  { title: 'Reconnect with backoff + jitter', html: 'random(0, min(30 s, 0.5 s × 2^attempt)). Server hints (<code>Retry-After</code>, close code 1013, GOAWAY) override the client\'s own schedule.' },
  { title: 'Resume (resync)', html: '<code>open(doc, lastRev)</code> + re-send unacked ops with the same <code>client_seq</code>. Server: delta if ≤ 5 K ops behind, else snapshot. Client transforms its local pending ops against the delta (Jupiter), then the world is consistent again.' },
])}
${c.tabs([
  { label: 'JS client (reconnect + resume)', html: c.code(CODE.jsClient, { lang: 'js', title: 'doc-channel.js' }) },
  { label: 'SQL: resync query', html: c.code(CODE.sqlResync, { lang: 'sql', title: 'ops since lastRev' }) },
  { label: 'Go gateway (heartbeat + bounded queue)', html: c.code(CODE.goGateway, { lang: 'go', title: 'gateway/conn.go' }) },
])}
${c.callout('warn', 'Heartbeat interval maths', `Ping interval must be <b>&lt; the smallest idle timeout on the path</b> (AWS ALB default 60 s, many NATs 30–120 s, mobile carriers sometimes ~30 s). 25 s is the common answer. Cost at S4: 10 M sockets ÷ 25 s = <b>400 K pings/s</b> — trivial for gateways (a 2-byte control frame, never forwarded to session servers), but it is also why mobile apps batch heartbeats with OS push to save battery.`)}

<h2>5. Reconnection storms</h2>
<p>Reconnects are <b>correlated</b>: a gateway crash, a deploy, a regional network blip or a laptop fleet waking up at 9:00 sends hundreds of thousands of clients back <i>at the same instant</i>. A new connection is ~50× more expensive than a steady one: TLS handshake (~1–2 ms CPU), auth check, routing lookup, ACL check, and a resync read from the op log.</p>
${c.lab('Reconnection storm — backoff, jitter and admission control', 'A gateway holding <b>N</b> sockets dies at t = 0. The remaining gateways can complete a limited number of <b>new</b> handshakes per second. When attempts exceed that capacity, handshakes time out half-done and the wasted CPU lowers goodput further (congestion collapse). Pick a strategy and press <b>Kill gateway</b>.', `
<div class="controls rs-row">
  <label>Sockets on dead gateway <input type="range" id="rs-rc-n" min="50000" max="1000000" step="50000" value="500000"><span class="control-val" id="rs-rc-n-v">500 K</span></label>
  <label>Spare handshake capacity <input type="range" id="rs-rc-cap" min="5000" max="100000" step="5000" value="30000"><span class="control-val" id="rs-rc-cap-v">30 K/s</span></label>
  <label>Client strategy
    <select id="rs-rc-strat">
      <option value="fixed">Retry every 1 s (no backoff)</option>
      <option value="expo">Exponential backoff, no jitter</option>
      <option value="jitter" selected>Exponential + full jitter</option>
      <option value="shed">Full jitter + server admission (Retry-After)</option>
      <option value="drain">Planned drain: server spreads reconnects over 30 s</option>
    </select></label>
  <button class="btn btn-danger btn-sm" id="rs-rc-run">💥 Kill gateway</button>
</div>
<canvas id="rs-rc-canvas" class="rs-mid"></canvas>
${c.stats([
  { label: 'Peak attempts/s', value: '—', id: 'rs-rc-peak' },
  { label: 'Time to 99 % reconnected', value: '—', id: 'rs-rc-t99' },
  { label: 'Wasted handshakes', value: '—', id: 'rs-rc-waste' },
  { label: 'Peak resync reads/s on op log', value: '—', id: 'rs-rc-resync' },
])}
<div id="rs-rc-verdict" class="rs-verdict">Press <b>Kill gateway</b>.</div>`)}
${c.code(CODE.pyStorm, { lang: 'python', title: 'admission.py — token bucket that hands out future reconnect slots' })}
${c.proscons(['Full jitter spreads N clients uniformly over the backoff window — the peak drops from N to ≈ N ÷ window.', 'Server-side admission keeps goodput at capacity: rejected clients cost a few µs, and the Retry-After hint schedules them into empty future slots.', 'Planned drains (deploys) can be made almost free: tell clients to reconnect over 30–60 s, oldest-first.'], ['Jitter alone cannot prevent overload when N ÷ window still exceeds capacity — you need admission too.', 'Long backoff caps (30 s+) delay recovery for unlucky clients; the UI must keep local editing working ("offline queue").', 'TLS session resumption and connection-level auth caching are needed to make each accept cheap.'])}

<h2>6. Fan-out and hot docs</h2>
<p>Every committed op must reach every other participant. <b>Deliveries = ops/s × recipients</b>. For 90 % of docs (single editor) that is just the ack. For a company all-hands agenda with 50 K viewers it is a different system.</p>
${c.diagram(`DIRECT (S1–S3)                                   BROADCAST TIER (S4+)
                                                  
 editor ─op─▶ collab server ──▶ socket 1           editor ─op─▶ doc session server (OT owner)
                     │──────▶ socket 2                              │ encode once
                     │──────▶  …                                    ├──▶ gateway 1 ──▶ 1 250 sockets (batched for viewers)
                     └──────▶ socket 50 000                         ├──▶ gateway 2 ──▶ 1 250 sockets
                                                                    │     …
 owner CPU ∝ ops × sockets  ✗                                       └──▶ gateway 40 ─▶ 1 250 sockets
                                                   owner CPU ∝ ops × gateways ✓   gateways absorb ops × sockets`, 'Direct fan-out makes the single-threaded doc owner pay for every socket. A broadcast tier makes it pay per gateway.')}
${c.lab('Fan-out & hot-doc simulator', 'One doc, one OT owner. Drag the <b>viewers</b> slider to 50 K, compare <b>direct</b> fan-out with a <b>broadcast tier</b>, and tune the presence coalescing rate and viewer batching. Capacity assumptions: the doc\'s owner event loop can write ~100 K small messages/s; a gateway node ~1 M/s; the region has 40 gateways.', `
<div class="controls rs-row">
  <label>Viewers <input type="range" id="rs-fo-viewers" min="0" max="50000" step="500" value="2000"><span class="control-val" id="rs-fo-viewers-v">2 K</span></label>
  <label>Editors <input type="range" id="rs-fo-editors" min="1" max="100" step="1" value="5"><span class="control-val" id="rs-fo-editors-v">5</span></label>
  <label>Op msgs/s per editor <input type="range" id="rs-fo-rate" min="0.5" max="3" step="0.5" value="1.5"><span class="control-val" id="rs-fo-rate-v">1.5</span></label>
  <label>Presence coalescing (max updates/s/user) <input type="range" id="rs-fo-hz" min="1" max="30" step="1" value="10"><span class="control-val" id="rs-fo-hz-v">10/s</span></label>
</div>
<div class="controls rs-row">
  <label>Fan-out
    <select id="rs-fo-tier"><option value="direct">Direct: owner writes every socket</option><option value="broadcast" selected>Broadcast tier via gateways</option></select></label>
  <label>Viewer batching <select id="rs-fo-batch"><option value="0">none (every op)</option><option value="250">250 ms</option><option value="500" selected>500 ms</option><option value="1000">1 s</option></select></label>
  <label>Viewer presence <select id="rs-fo-vpres"><option value="count" selected>aggregate count ("1,204 viewing")</option><option value="each">every viewer's cursor to everyone</option></select></label>
</div>
<svg id="rs-fo-topo" class="rs-topo" viewBox="0 0 900 250" preserveAspectRatio="xMidYMid meet"></svg>
${c.stats([
  { label: 'Owner msgs/s (cap 100 K)', value: '—', id: 'rs-fo-owner' },
  { label: 'Owner utilisation', value: '—', id: 'rs-fo-util' },
  { label: 'Per-gateway msgs/s (cap 1 M)', value: '—', id: 'rs-fo-gw' },
  { label: 'Total deliveries/s', value: '—', id: 'rs-fo-tot' },
  { label: 'Egress', value: '—', id: 'rs-fo-bw' },
  { label: 'Viewer p99 propagation', value: '—', id: 'rs-fo-p99' },
])}
<canvas id="rs-fo-chart" class="rs-mid"></canvas>
<div id="rs-fo-verdict" class="rs-verdict"></div>`)}
${c.code(CODE.javaFanout, { lang: 'java', title: 'Encode once, send per gateway' })}
${c.table(['Hot-doc technique', 'What it buys', 'Cost'], [
  ['Broadcast tier (owner → gateways → sockets)', 'owner work ∝ gateways (~40), not sockets (50 K)', 'one more hop (+1–3 ms), subscription bookkeeping per gateway'],
  ['Editor cap (~100) — the rest join as viewers', 'bounds OT concurrency & presence N²', 'product limit ("You can view; editing is full")'],
  ['Viewer batching 250 ms–1 s', 'viewer msgs/s capped at 1–4 regardless of typing rate', 'viewers lag ≤ batch interval — invisible to readers'],
  ['Aggregate viewer presence', 'removes the V² term', 'no individual viewer cursors (nobody wants 50 K cursors anyway)'],
  ['Relay tree / CDN-style streaming for 1 M+ viewers', 'gateway tier itself can\'t hold all subscribers in one region', 'extra hop per level; ordering via rev numbers'],
  ['Read-only snapshot + delta via CDN (live-blog mode)', 'viewers don\'t need a socket to the doc at all', 'seconds of delay; product decision'],
])}

<h2>7. Presence & cursors</h2>
<p>Presence = who is here, where their cursor/selection is, what color. It is <b>ephemeral, lossy-OK, high-frequency</b> — the opposite of ops.</p>
<div class="rs-cols">
<div>
${c.table(['', 'Ops', 'Presence'], [
  ['Durability', 'must never be lost (ack after durable write)', 'lost? the next update replaces it'],
  ['Ordering', 'total order (rev)', 'latest-wins per user'],
  ['Rate', '1–1.5 msgs/s per active editor', 'raw mousemove/selection 30–60/s → coalesced ≤ 10/s'],
  ['Storage', 'op log (Bigtable)', 'memory (+ Redis hash with TTL 30 s at S2)'],
  ['Fan-out to viewers', 'yes (batched)', 'aggregate count only'],
])}
</div>
<div>
${c.steps([
  { title: 'Client coalesces', html: 'Keep only the latest selection; send at most every 100 ms and only if changed.' },
  { title: 'Tag with rev', html: 'A cursor at index 125 <i>at rev 4182</i>. A receiver at rev 4185 transforms it through ops 4183–4185 (same transform as ops) before drawing.' },
  { title: 'Server coalesces again', html: 'Owner/gateway keeps <code>latest[user]</code> per socket and flushes every 100 ms — a slow socket never accumulates stale cursors.' },
  { title: 'Expire', html: 'No update for 30 s (or socket closed) → remove avatar. A late joiner gets the current map in the open reply.' },
])}
</div>
</div>
${c.code(CODE.redisPresence, { lang: 'redis', title: 'S2: presence in Redis (ephemeral, TTL)' })}

<h2>8. Backpressure & slow consumers</h2>
<p>The owner produces ops at the doc's pace; one viewer on a 50 kbps hotel Wi-Fi drains at its own. Something has to give. The rule: <b>the slow client pays, never the doc</b>.</p>
${c.lab('Slow-consumer backpressure', 'One doc, 4 fast clients and 1 slow client. Choose how the server treats the slow one and watch three lines: the <b>slow client\'s lag</b>, the <b>fast clients\' lag</b>, and the <b>server memory</b> held for the slow socket.', `
<div class="controls rs-row">
  <label>Slow client bandwidth <input type="range" id="rs-bp-bw" min="8" max="400" step="8" value="48"><span class="control-val" id="rs-bp-bw-v">48 kbps</span></label>
  <label>Active editors in doc <input type="range" id="rs-bp-ed" min="1" max="40" step="1" value="20"><span class="control-val" id="rs-bp-ed-v">20</span></label>
  <label>Policy
    <select id="rs-bp-policy">
      <option value="unbounded">Unbounded queue</option>
      <option value="block">Blocking write (owner waits for the socket)</option>
      <option value="compose">Bounded: drop stale presence + compose ops</option>
      <option value="resync" selected>Bounded + disconnect & resync when lag > 5 s</option>
    </select></label>
  <button class="btn btn-primary btn-sm" id="rs-bp-run">▶ Run 60 s</button>
</div>
<canvas id="rs-bp-canvas" class="rs-mid"></canvas>
${c.stats([
  { label: 'Slow client lag', value: '—', id: 'rs-bp-slow' },
  { label: 'Fast clients lag', value: '—', id: 'rs-bp-fast' },
  { label: 'Server memory for slow socket', value: '—', id: 'rs-bp-mem' },
  { label: 'Resyncs', value: '—', id: 'rs-bp-rs' },
])}
<div id="rs-bp-verdict" class="rs-verdict">Press <b>Run</b>.</div>`)}
${c.steps([
  { title: 'Bound everything', html: 'Per-socket send queue: ~256 frames or ~256 KB. Per gateway link: bounded too. Unbounded queues turn one slow client into an OOM for 500 K healthy ones.' },
  { title: 'Shed what is cheap to lose', html: 'Presence first (keep newest per user), then <b>compose</b> queued ops into one (typing runs compose to ~30 % of their size).' },
  { title: 'Cut over to resync', html: 'If the oldest queued frame is &gt; 5 s old or the queue is full: close with code 4008 "lagging". The client reconnects with <code>lastRev</code> and gets one delta (or snapshot) — the op log is the replay buffer, so the server needn\'t hold one.' },
  { title: 'Never block the owner', html: 'The owner hands frames to gateways via non-blocking offers. A blocking write puts the slowest socket on the critical path of every keystroke in the doc.' },
])}

<h2>9. Scale lens: what changes S0 → S5</h2>
${c.table(['Stage', 'Transport & sockets', 'Fan-out', 'Presence', 'Reconnect / resync'], [
  ['S0', 'none — HTTP PUT whole doc', 'none ("reload")', 'none', 'n/a'],
  ['S1', 'WebSocket on the one app server', 'in-process loop over the doc\'s sockets', 'in-process map', 'resync from Postgres <code>doc_operations</code> range scan'],
  ['S2', 'L7 LB with sticky routing to the owner; WS + long-poll fallback', 'owner writes its own sockets; Redis pub/sub if a client landed elsewhere', 'Redis <code>presence:{doc}</code> hash, TTL 30 s', 'reconnect may land on another server → redirect to owner via <code>doc:owner:{doc_id}</code>'],
  ['S3', 'same, ~40 collab servers, ~25 K sockets each', 'same; hot docs now visibly hurt the owner box', 'Redis per doc; cursors coalesced', 'Bigtable range scan <code>{doc_id}#{rev}</code>; snapshot if &gt; 5 K behind'],
  ['S4', '<b>edge gateways</b> hold 500 K–1 M sockets; session servers hold none', '<b>broadcast tier</b>; viewer batching; editor cap', 'owner memory, ≤ 10/s/user, aggregated for viewers', 'admission control, drains, jitter; resync is a hot-path read (cache recent ops)'],
  ['S5', 'gateways in every region/PoP, forward to the doc\'s home region', 'cross-region: one copy per remote region, then local fan-out', 'same, presence crosses regions once', 'region failover = owner moves with new epoch → all clients resync once'],
])}
`;
      const H2 = `
<h2>10. Failure scenarios</h2>
${c.scenario({
  title: 'Gateway deploy triggers a reconnect storm that takes down the healthy gateways',
  severity: 'critical',
  context: 'S4, one region: 20 gateways × 500 K sockets. A rolling deploy restarts gateways 4 at a time with a 30 s pause.',
  symptoms: ['New-connection rate spikes from ~2 K/s to 2 M/s; TLS handshake CPU at 100 % on surviving gateways', 'Handshake timeouts → client retries → attempts/s keep rising even though no more gateways are down', 'Op-log read QPS (resync) 50× normal; "Trying to connect…" banners for minutes', 'Healthy gateways fail health checks under CPU and get restarted too (cascade)'],
  rootCause: 'Restart = abrupt close of 2 M sockets. Clients reconnect immediately with fixed/no-jitter backoff; spare capacity is sized for steady state, not handshakes/s. Retries amplify load (congestion collapse).',
  impact: 'Region-wide editing outage of 5–15 min; local edits keep queueing (no data loss thanks to the offline queue), but users see red banners and duplicate-tab confusion.',
  solutions: [
    { name: 'Graceful drain', how: 'Before stopping, the gateway stops accepting, sends each client a <code>reconnect</code> hint with a random delay over 30–60 s (or HTTP/2 GOAWAY), waits, then exits. The LB marks it draining first.', pros: ['Turns a spike into a ramp', 'Zero client changes if the protocol has a hint'], cons: ['Deploys take longer', 'Does nothing for crashes'], when: 'Every planned restart.' },
    { name: 'Client full jitter + cap', how: 'sleep = random(0, min(30 s, 0.5 s·2^n)). First reconnect also jittered (0–1 s) unless the user is typing.', code: { lang: 'js', title: 'backoff', code: 'const delay = Math.random() * Math.min(30000, 500 * 2 ** attempt);' }, pros: ['Cheap, spreads load'], cons: ['Old clients never update; you need server-side protection too'], when: 'Always — table stakes.' },
    { name: 'Server admission control', how: 'Token bucket per gateway for new handshakes; over budget → 503/close 1013 with <code>Retry-After</code> computed from backlog. Rejecting before TLS (at the L4 LB / SYN level) is even cheaper.', pros: ['Goodput stays at capacity', 'Protects op log from resync storms'], cons: ['Needs careful tuning; too strict = slow recovery'], when: 'Any fleet with &gt; 100 K sockets per node.' },
  ],
  takeaway: 'Size gateways for <b>handshakes per second</b> during failure, not just sockets at steady state — and make every restart a drain.',
})}
${c.scenario({
  title: 'Hot doc: an all-hands agenda with 40 K viewers melts its owner',
  severity: 'high',
  context: 'S3 architecture (owner writes every socket directly). CEO shares the agenda doc company-wide; 6 people edit live during the meeting.',
  symptoms: ['That one collab server at 100 % CPU; ops in the doc take 5–20 s to appear', 'Other docs owned by the same server also lag (noisy neighbour)', 'Owner lease renewals miss their deadline → ownership flaps → resync storm in that doc'],
  rootCause: 'Direct fan-out: 6 editors × 1.5 ops/s + cursors at 30/s raw → ~100 msgs/s × 40 K sockets = 4 M writes/s from one event loop; viewers\' presence was also broadcast (V² term).',
  impact: 'The meeting\'s doc is unusable; collateral damage to ~2 K other docs on the same server.',
  solutions: [
    { name: 'Broadcast tier', how: 'Owner → one message per gateway → gateways fan out. Owner cost becomes ops × 40.', pros: ['Removes the per-socket term from the owner'], cons: ['Extra hop; gateways need subscription state'], when: 'S4+ or as soon as hot docs appear.' },
    { name: 'Viewer mode', how: 'Beyond 100 editors (or for viewers) batch ops every 500 ms, aggregate presence to a count, don\'t send viewer cursors.', pros: ['Viewer cost ≤ 2 msgs/s each'], cons: ['Viewers lag by ≤ batch interval'], when: 'Docs with &gt; ~200 subscribers.' },
    { name: 'Isolate hot docs', how: 'Detect subscriber count; move the doc to a dedicated session server (new owner epoch) so neighbours are safe.', pros: ['Blast radius contained'], cons: ['Migration = one resync for everyone in the doc'], when: 'Subscriber count crosses a threshold (e.g. 5 K).' },
  ],
  takeaway: 'Fan-out cost belongs to the tier that scales horizontally (gateways), never to the single-threaded owner of a doc.',
})}
${c.scenario({
  title: 'Silent socket death behind a corporate NAT',
  severity: 'medium',
  context: 'Enterprise customer; office NAT drops idle TCP mappings after 30 s. Gateway pings every 60 s.',
  symptoms: ['Users report "my colleague\'s edits stopped showing up" until they type', 'Server thinks the socket is alive; pushes go into a black hole until TCP retransmits time out (~15 min!)', 'When the user types, the op gets no ack → reconnect → sudden burst of missed edits appears'],
  rootCause: 'Heartbeat interval (60 s) &gt; NAT idle timeout (30 s). No client-side watchdog on "nothing received".',
  impact: 'Stale views, edits appear late, people overwrite text they could not see.',
  solutions: [
    { name: 'Ping &lt; smallest idle timeout', how: 'Ping every 25 s (20 s for known-hostile networks). The ping keeps the NAT mapping alive.', pros: ['Simple'], cons: ['More wakeups on mobile'], when: 'Default.' },
    { name: 'Client watchdog', how: 'If nothing (including pings) arrives for 45 s → close & reconnect with lastRev. If an op isn\'t acked in 5 s → reconnect immediately.', pros: ['Detects every zombie within bounded time'], cons: ['False positives on very slow links (fine: resync is cheap)'], when: 'Always.' },
  ],
  takeaway: 'Liveness must be proven continuously from <b>both</b> sides; absence of errors is not presence of a connection.',
})}
${c.scenario({
  title: 'One slow consumer causes an OOM on a gateway with 600 K sockets',
  severity: 'high',
  context: 'Gateway send queues were unbounded "to never drop an op". A hot doc + a few hundred clients on a congested mobile network.',
  symptoms: ['Gateway RSS grows steadily over hours; GC pauses lengthen', 'p99 delivery latency for <i>all</i> sockets on the node climbs', 'OOM kill → 600 K reconnects (see scenario 1)'],
  rootCause: 'Unbounded per-socket queues buffer ops for clients that can never catch up; memory is held for data the op log already stores durably.',
  impact: 'Node crash → reconnect storm; a handful of bad networks become a regional incident.',
  solutions: [
    { name: 'Bounded queue + resync', how: 'Cap at 256 frames / 256 KB / 5 s lag. On overflow close with 4008 and let the client resync from <code>lastRev</code>.', pros: ['Memory bounded; op log is the replay buffer'], cons: ['Slow clients see a reconnect blip'], when: 'Always.' },
    { name: 'Coalesce before dropping', how: 'Replace stale presence in place; compose consecutive queued ops into one.', pros: ['Slow-but-not-dead clients keep up'], cons: ['Compose cost on the gateway (cheap for text ops)'], when: 'Before resorting to disconnect.' },
  ],
  takeaway: 'Durability lives in the op log, not in socket buffers — so buffers can (and must) be small.',
})}

<h2>11. Hard follow-up questions</h2>
${c.details('Q1. Why not run OT on the gateways to save a hop?', `<p>Because OT needs <b>one sequencer per doc</b>. Gateways are chosen by the <i>client</i> (nearest PoP), so the editors of one doc land on many gateways. Putting the sequencer there would need cross-gateway consensus per op. Separating "connection affinity" (gateway by user location) from "compute affinity" (session server by doc) is exactly the S4 change — and it also lets you deploy/restart gateways without moving doc ownership.</p>`)}
${c.details('Q2. How do you guarantee ordering when a client receives ops via a broadcast tier and acks via the owner?', `<p>Every op carries its <code>rev</code>. The client applies ops strictly in rev order; a gap (got 4185, expected 4184) buffers briefly and, if not filled in ~1 s, triggers a resync from the last contiguous rev. The ack for my own op carries its rev too, so my op takes its slot in the same sequence. Transport ordering is a nice-to-have; rev ordering is the contract.</p>`)}
${c.details('Q3. How many sockets per gateway, really? What limits it?', `<p>Memory and file descriptors first: ~10–30 KB per idle TLS WebSocket (tuned kernel buffers 4–8 KB each way, TLS state, app struct, goroutine/epoll entry) → 1 M sockets ≈ 20–30 GB. Then CPU for TLS handshakes during churn and for heartbeats (400 K pings/s fleet-wide is small). Ephemeral ports aren\'t a limit for inbound connections (the 4-tuple includes the client IP). Practical answer: 500 K–1 M per node with headroom so the fleet survives N−2 nodes <i>including the reconnect wave</i>.</p>`)}
${c.details('Q4. A user opens the same doc in 3 tabs. Three presences? Three sockets?', `<p>One socket per tab (tabs are independent clients with their own <code>client_id</code> and Jupiter state) — or, with a SharedWorker / leader-tab election, one socket per browser. Presence is keyed per session but the UI groups by user: show one avatar, maybe with the most recently active cursor. Edits from both tabs are just two clients; OT handles them.</p>`)}
${c.details('Q5. Viewers get ops batched every 500 ms. Doesn\'t that break "sub-second"?', `<p>The SLO "collaborator sees your keystroke p50 &lt; 100 ms" is for <b>editors</b>, who need it to avoid typing over each other. A reader cannot tell 100 ms from 500 ms. Batching also composes ops (fewer bytes) and reduces wakeups on mobile. If a viewer starts editing, they're promoted: unbatched stream + cursor fan-out.</p>`)}
${c.details('Q6. How does cross-region fan-out work at S5?', `<p>The owner lives in the home region. For each <i>remote</i> region with subscribers, it sends one copy over the backbone to a regional relay; the relay fans out to that region's gateways. 1 000 viewers in Tokyo for a US doc cost the owner one message, not 1 000. Editors in Tokyo still pay the round-trip to the US owner for acks (~150 ms) — local echo hides it.</p>`)}
${c.details('Q7. What do you put in the resync response when a client was offline for 2 days?', `<p>Rule of thumb: if <code>head_rev − lastRev</code> &gt; ~5 K ops or the delta bytes &gt; snapshot bytes, send the latest snapshot (from the recent-snapshot cache) plus the tail; the client then rebases its own pending ops (see <a href="#/offline-editing-sync">offline editing</a>). Past the 30-day hot op-log window you <i>must</i> snapshot — older ops are compacted into history chunks.</p>`)}
${c.details('Q8. How do you rate-limit a malicious client spamming presence or ops?', `<p>Per-connection token buckets at the gateway (presence ≤ 10/s, ops ≤ ~20 msgs/s burst), message size caps (e.g. 64 KB/op, larger pastes chunked), per-user/doc quotas in <code>quotas(principal, resource, window_start, used)</code>. Violations: drop presence silently, reject ops with <code>RATE_LIMITED</code> + retry_after, escalate to disconnect. Gateways enforce this so session servers never see the flood.</p>`)}

${c.quiz([
  { q: 'A gateway pings clients every 60 s; the office NAT expires idle mappings after 30 s. What do users see?', options: ['Nothing — TCP keepalive handles it', 'Remote edits silently stop arriving until they type or a watchdog fires', 'The browser shows a WebSocket error immediately', 'Higher CPU on the gateway'], answer: 1, explain: 'The mapping is gone but neither side gets a FIN; pushes vanish. Ping more often than the smallest idle timeout and add a client watchdog.' },
  { q: 'Why does long-poll sometimes add a full RTT of latency compared with WebSocket?', options: ['HTTP is slower than TCP', 'Events that occur while the client is re-issuing its poll must wait for the next request to arrive', 'Long-poll compresses messages', 'Because of TLS'], answer: 1, explain: 'After each response the client needs a round trip before the server has a pending request again; events in that gap queue.' },
  { q: 'A hot doc has 5 editors and 40 K viewers. Which change reduces the OWNER\'s work the most?', options: ['Faster JSON encoding', 'Broadcast tier: one message per gateway instead of per socket', 'Bigger Bigtable cluster', 'Shorter heartbeat interval'], answer: 1, explain: 'Owner cost goes from ops × sockets to ops × gateways (~40).' },
  { q: 'Why are cursors NOT stored in the op log?', options: ['They are too big', 'They are ephemeral, high-frequency and latest-wins; persisting them adds write load and pollutes history for no durability value', 'Bigtable can\'t store them', 'Because of GDPR'], answer: 1, explain: 'Presence is lossy-OK state. Keep it in memory/Redis with a TTL.' },
  { q: '500 K clients reconnect with exponential backoff but NO jitter. What happens?', options: ['Load is spread evenly', 'Synchronized waves at 1 s, 2 s, 4 s… each overloading the fleet', 'Clients give up', 'Nothing — backoff alone is enough'], answer: 1, explain: 'Without jitter every client retries at the same instants. Full jitter randomises within the window.' },
  { q: 'Best policy for a viewer whose queue is 6 s behind?', options: ['Block the owner until it drains', 'Keep buffering — never drop data', 'Drop stale presence, compose ops, and if still lagging disconnect so it resyncs from lastRev', 'Kick the user out of the doc permanently'], answer: 2, explain: 'The op log is the durable replay buffer; the socket queue can be small.' },
  { q: 'A client reconnects and re-sends an op whose ack was lost. How do you avoid applying it twice?', options: ['Compare op text', 'UNIQUE(doc_id, client_id, client_seq) — duplicate returns the original ack/rev', 'Clients never resend', 'Use LWW timestamps'], answer: 1, explain: 'client_id + client_seq is the idempotency key for ops.' },
])}
${c.takeaways([
  'Three different scaling problems: <b>sockets</b> (memory), <b>fan-out</b> (CPU/egress), <b>reconnects</b> (correlated handshakes/s).',
  'WebSocket by default, with a streaming-HTTP / long-poll fallback detected in ~3 s; SSE is a fine viewer channel. HTTP/2 makes POST-per-op cheap.',
  'Heartbeat every ~25 s (below every idle timeout) + client watchdog (45 s silence, 5 s unacked op).',
  'Reconnect = <b>resume</b>: <code>open(doc, lastRev)</code>, re-send unacked ops with the same <code>client_seq</code>, delta or snapshot back.',
  'Backoff with <b>full jitter</b> + server admission with Retry-After + graceful drains turn storms into ramps.',
  'Hot docs: owner → gateways → sockets, viewer batching, aggregated viewer presence, editor cap ≈ 100.',
  'Presence is ephemeral: coalesced to ≤ 10/s/user, tagged with rev, in memory/Redis with TTL, never in the op log.',
  'Bound every queue; the slow client pays (drop presence → compose → resync), never the doc owner.',
])}
`;
      root.innerHTML = H1 + H2;
      const $ = (s) => root.querySelector(s);
      const fmtK = (n) => (n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + ' M' : n >= 1e3 ? (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + ' K' : String(Math.round(n)));
      const setStat = (id, v, tone) => {
        const el = $('#' + id);
        if (!el) return;
        el.querySelector('.stat-value').innerHTML = v;
        el.className = 'stat' + (tone ? ' stat-' + tone : '');
      };
      const verdict = (id, cls, html) => {
        const el = $('#' + id);
        el.className = 'rs-verdict ' + (cls || '');
        el.innerHTML = html;
      };

      /* ---------------- Lab 1: transport comparison ---------------- */
      {
        const cv = $('#rs-tr-canvas');
        const W = 6000;
        let model = null;
        let start = 0;
        let animating = false;
        const COL = { ws: '#60a5fa', lp: '#f97316', sse: '#22c55e', up: '#94a3b8' };

        function build() {
          const rtt = +$('#rs-tr-rtt').value, rate = +$('#rs-tr-rate').value, upRate = +$('#rs-tr-up').value;
          const h2 = $('#rs-tr-h2').checked, proxy = $('#rs-tr-proxy').checked;
          $('#rs-tr-rtt-v').textContent = rtt + ' ms';
          $('#rs-tr-rate-v').textContent = rate + '/s';
          $('#rs-tr-up-v').textContent = upRate + '/s';
          const rand = sim.rng(7 + rate * 13 + upRate * 101);
          const owd = () => (rtt / 2) * (0.92 + rand() * 0.16);
          const down = [];
          let t = 150;
          for (;;) { t += (-Math.log(1 - rand()) * 1000) / rate; if (t >= W * 0.9) break; down.push({ t, bytes: 70 + Math.floor(rand() * 60) }); }
          const ups = [];
          if (upRate > 0) { t = 0; for (;;) { t += (-Math.log(1 - rand()) * 1000) / upRate; if (t >= W * 0.9) break; ups.push({ t, bytes: 90 + Math.floor(rand() * 50) }); } }
          const HDR = h2 ? 45 : 650; // request + response headers per HTTP exchange
          const postUps = () => ups.map((u) => ({ t: u.t, a: u.t + owd(), bytes: u.bytes + HDR }));

          function longPoll(begin) {
            const dl = [], polls = [];
            let p = begin + owd();
            polls.push({ c: begin, s: p });
            let i = 0, responses = 0;
            while (i < down.length) {
              const respondAt = Math.max(down[i].t, p);
              const batch = [];
              while (i < down.length && down[i].t <= respondAt) batch.push(down[i++]);
              const arrive = respondAt + owd();
              batch.forEach((e) => dl.push({ t: e.t, s: respondAt, a: arrive, bytes: e.bytes }));
              responses++;
              const next = arrive + owd();
              polls.push({ c: arrive, s: next });
              p = next;
            }
            return { dl, polls, requests: responses + 1, hdrBytes: (responses + 1) * HDR };
          }

          const lanes = [];
          // WebSocket
          if (proxy) {
            const lp = longPoll(3000);
            lanes.push({ key: 'ws', name: 'WebSocket', sub: 'Upgrade stripped → long-poll after 3 s', dl: lp.dl, polls: lp.polls, up: postUps().map((u) => ({ ...u, a: Math.max(u.a, 3000 + rtt / 2) })), requests: lp.requests + ups.length + 1, hdr: lp.hdrBytes, fallback: true });
          } else {
            lanes.push({ key: 'ws', name: 'WebSocket', sub: 'one full-duplex connection', dl: down.map((e) => { const a = e.t + owd(); return { t: e.t, s: e.t, a, bytes: e.bytes + 2 }; }), polls: [], up: ups.map((u) => ({ t: u.t, a: u.t + owd(), bytes: u.bytes + 6 })), requests: 1, hdr: 0 });
          }
          // Long-poll
          const lp = longPoll(0);
          lanes.push({ key: 'lp', name: 'Long-poll', sub: 'hanging GET + POST per op batch', dl: lp.dl, polls: lp.polls, up: postUps(), requests: lp.requests + ups.length, hdr: lp.hdrBytes });
          // SSE
          let sseDl;
          const held = [];
          if (proxy) {
            sseDl = [];
            let acc = 0, pend = [];
            down.forEach((e) => {
              pend.push(e); acc += e.bytes + 22;
              if (acc >= 4096) { const a = e.t + owd(); pend.forEach((x) => sseDl.push({ t: x.t, s: e.t, a, bytes: x.bytes + 22 })); pend = []; acc = 0; }
            });
            pend.forEach((x) => held.push(x));
          } else sseDl = down.map((e) => ({ t: e.t, s: e.t, a: e.t + owd(), bytes: e.bytes + 22 }));
          lanes.push({ key: 'sse', name: 'SSE + POST', sub: proxy ? 'proxy buffers the stream (4 KB)' : 'event stream down, POST up', dl: sseDl, held, polls: [], up: postUps(), requests: 1 + ups.length, hdr: HDR });

          lanes.forEach((L) => {
            const lat = L.dl.map((d) => d.a - d.t);
            const heldN = (L.held || []).length;
            L.avg = lat.length ? lat.reduce((a, b) => a + b, 0) / lat.length : 0;
            L.max = lat.length ? Math.max(...lat) : 0;
            L.heldN = heldN;
            const bytes = L.dl.reduce((a, d) => a + d.bytes, 0) + L.up.reduce((a, d) => a + d.bytes, 0) + L.hdr;
            const payload = down.reduce((a, d) => a + d.bytes, 0) + ups.reduce((a, d) => a + d.bytes, 0);
            L.wire = bytes;
            L.overhead = (bytes - payload) / Math.max(1, down.length + ups.length);
          });
          model = { lanes, rtt, down, ups, h2, proxy };
          renderTable();
        }

        function renderTable() {
          const L = model.lanes;
          $('#rs-tr-table').innerHTML = c.table(['Transport', 'Avg delay (server → you)', 'Worst delay', 'Overhead bytes / message', 'HTTP requests in 6 s', 'Notes'], L.map((l) => [
            `<b style="color:${COL[l.key]}">${l.name}</b>`,
            l.heldN && !l.dl.length ? '<span class="bad">never (buffered)</span>' : `${Math.round(l.avg)} ms`,
            l.heldN ? `<span class="bad">∞ — ${l.heldN} ops stuck in proxy</span>` : `${Math.round(l.max)} ms`,
            `${Math.round(l.overhead)} B`,
            String(l.requests),
            l.sub,
          ]));
          const ws = L[0], lpl = L[1], sse = L[2];
          if (model.proxy) verdict('rs-tr-verdict', 'bad', `<b>Buffering proxy:</b> WebSocket upgrade fails → 3 s of nothing, then long-poll. SSE looks connected but the proxy holds events until 4 KB accumulate — <b>${sse.heldN} ops never arrived</b> in 6 s. Long-poll is ugly but <i>works</i>. This is exactly why Google shipped BrowserChannel and why you need an automatic fallback (and <code>X-Accel-Buffering: no</code>).`);
          else verdict('rs-tr-verdict', lpl.avg > ws.avg * 1.25 ? 'warn' : 'good', `WebSocket avg <b>${Math.round(ws.avg)} ms</b> ≈ one-way delay with <b>${Math.round(ws.overhead)} B</b> overhead/msg. Long-poll avg <b>${Math.round(lpl.avg)} ms</b>: events that land during a re-poll gap wait up to a full RTT, and each cycle costs ~${model.h2 ? 45 : 650} B of headers${model.h2 ? ' (HTTP/2 HPACK makes this small)' : ' — try HTTP/2'}. SSE matches WebSocket latency downstream; its upstream POSTs cost headers.`);
        }

        function draw(now) {
          const p = sim.prepCanvas(cv);
          if (!p || !model) return;
          const { ctx: g, w, h } = p;
          const L0 = 150, R = w - 14;
          const X = (t) => L0 + (Math.min(t, W) / W) * (R - L0);
          const laneH = (h - 20) / 3;
          g.font = '11px ui-monospace, monospace';
          // time axis
          g.fillStyle = '#64748b';
          for (let s = 0; s <= 6; s++) { g.fillText(s + 's', X(s * 1000) - 6, h - 4); g.strokeStyle = '#141c30'; g.beginPath(); g.moveTo(X(s * 1000), 4); g.lineTo(X(s * 1000), h - 16); g.stroke(); }
          model.lanes.forEach((L, li) => {
            const top = li * laneH + 8, yS = top + 14, yC = top + laneH - 22;
            g.fillStyle = COL[L.key]; g.font = 'bold 12px ui-monospace, monospace'; g.fillText(L.name, 6, yS + 4);
            g.font = '10.5px ui-monospace, monospace'; g.fillStyle = '#94a3b8';
            g.fillText('server', 6, yS + 18); g.fillText('browser', 6, yC + 4);
            g.strokeStyle = '#334155'; g.lineWidth = 1;
            g.beginPath(); g.moveTo(L0, yS); g.lineTo(R, yS); g.moveTo(L0, yC); g.lineTo(R, yC); g.stroke();
            if (L.fallback) { g.fillStyle = '#ef444433'; g.fillRect(L0, yS - 6, X(3000) - L0, yC - yS + 12); g.fillStyle = '#fca5a5'; g.fillText('WS handshake hangs…', L0 + 6, (yS + yC) / 2 + 4); }
            // polls (dotted up)
            g.setLineDash([2, 4]); g.strokeStyle = COL[L.key] + '88';
            L.polls.forEach((q) => { if (q.c > now) return; const e = Math.min(q.s, now); const f = (e - q.c) / Math.max(1, q.s - q.c); g.beginPath(); g.moveTo(X(q.c), yC); g.lineTo(X(q.c + (q.s - q.c) * f), yC + (yS - yC) * f); g.stroke(); });
            g.setLineDash([]);
            // ups
            g.strokeStyle = COL.up; g.lineWidth = 1;
            L.up.forEach((u) => { if (u.t > now) return; const f = Math.min(1, (now - u.t) / Math.max(1, u.a - u.t)); g.beginPath(); g.moveTo(X(u.t), yC); g.lineTo(X(u.t + (u.a - u.t) * f), yC + (yS - yC) * f); g.stroke(); });
            // queued at server (waiting for poll / proxy)
            g.strokeStyle = '#ef4444'; g.lineWidth = 3;
            L.dl.forEach((d) => { if (d.t > now || d.s - d.t < 5) return; g.beginPath(); g.moveTo(X(d.t), yS); g.lineTo(X(Math.min(d.s, now)), yS); g.stroke(); });
            (L.held || []).forEach((d) => { if (d.t > now) return; g.beginPath(); g.moveTo(X(d.t), yS); g.lineTo(X(now), yS); g.stroke(); });
            // downs
            g.strokeStyle = COL[L.key]; g.lineWidth = 2;
            L.dl.forEach((d) => {
              if (d.s > now) return;
              const f = Math.min(1, (now - d.s) / Math.max(1, d.a - d.s));
              const x2 = X(d.s + (d.a - d.s) * f), y2 = yS + (yC - yS) * f;
              g.beginPath(); g.moveTo(X(d.s), yS); g.lineTo(x2, y2); g.stroke();
              if (f >= 1) { g.fillStyle = COL[L.key]; g.beginPath(); g.arc(x2, yC, 3, 0, 7); g.fill(); }
            });
            g.lineWidth = 1;
          });
          // now cursor
          if (now < W) { g.strokeStyle = '#eab30899'; g.beginPath(); g.moveTo(X(now), 4); g.lineTo(X(now), h - 16); g.stroke(); }
        }

        const replay = () => { build(); start = performance.now(); animating = true; };
        ctx.interval(() => {
          if (!animating) return;
          const now = performance.now() - start;
          draw(now);
          if (now > W + 400) animating = false;
        }, 33);
        ['#rs-tr-rtt', '#rs-tr-rate', '#rs-tr-up', '#rs-tr-h2', '#rs-tr-proxy'].forEach((s) => $(s).addEventListener('input', replay));
        $('#rs-tr-h2').addEventListener('change', replay);
        $('#rs-tr-proxy').addEventListener('change', replay);
        $('#rs-tr-run').addEventListener('click', replay);
        replay();
      }

      /* ---------------- Lab 2: reconnection storm ---------------- */
      {
        const cv = $('#rs-rc-canvas');
        let result = null, shown = 0;
        const label = () => {
          $('#rs-rc-n-v').textContent = fmtK(+$('#rs-rc-n').value);
          $('#rs-rc-cap-v').textContent = fmtK(+$('#rs-rc-cap').value) + '/s';
        };
        function simulate() {
          const N = +$('#rs-rc-n').value, cap = +$('#rs-rc-cap').value, strat = $('#rs-rc-strat').value;
          const S = Math.min(N, 20000), scale = N / S, dt = 0.1, T = 150;
          const rand = sim.rng(42);
          const next = new Float64Array(S), k = new Uint8Array(S), done = new Uint8Array(S);
          for (let i = 0; i < S; i++) next[i] = strat === 'drain' ? rand() * 30 : strat === 'jitter' || strat === 'shed' ? rand() * 1 : rand() * 0.2;
          const capS = (cap * dt) / scale;
          let nextFree = 0, connected = 0, wasted = 0;
          const att = [], ok = [], conn = [];
          let t99 = null;
          const backoff = (i) => {
            const ceil = Math.min(30, 0.5 * 2 ** k[i]);
            if (strat === 'fixed') return 1;
            if (strat === 'expo') return ceil;
            return rand() * ceil;
          };
          let tEnd = T;
          for (let step = 0; step * dt < T; step++) {
            const t = step * dt;
            const idx = [];
            for (let i = 0; i < S; i++) if (!done[i] && next[i] < t + dt) idx.push(i);
            const A = idx.length;
            let succ;
            if (strat === 'shed') succ = Math.min(A, Math.floor(capS * 0.97));
            else if (A <= capS) succ = A;
            else succ = Math.floor(capS * Math.max(0.22, 1 / (1 + 0.6 * (A / capS - 1))));
            for (let j = idx.length - 1; j > 0; j--) { const r = Math.floor(rand() * (j + 1)); const tmp = idx[j]; idx[j] = idx[r]; idx[r] = tmp; }
            idx.forEach((i, j) => {
              if (j < succ) { done[i] = 1; connected++; return; }
              wasted++;
              k[i] = Math.min(k[i] + 1, 10);
              if (strat === 'shed') {
                nextFree = Math.max(nextFree, t + dt);
                next[i] = nextFree;
                nextFree += dt / (capS * 0.9);
              } else next[i] = t + 1 + backoff(i); // 1 s handshake timeout before the client notices
            });
            att.push((A * scale) / dt); ok.push((succ * scale) / dt); conn.push(connected / S);
            if (t99 == null && connected / S >= 0.99) t99 = t + dt;
            if (connected >= S && t > 5) { tEnd = t + 3; for (let z = 0; z < 30; z++) { att.push(0); ok.push(0); conn.push(1); } break; }
          }
          return { att, ok, conn, t99, wasted: wasted * scale, cap, N, strat, tEnd, dt };
        }
        function drawUpTo(n) {
          const r = result;
          sim.lineChart(cv, {
            series: [
              { name: 'attempts/s', color: '#f97316', data: r.att.slice(0, n) },
              { name: 'successful connects/s', color: '#22c55e', data: r.ok.slice(0, n) },
              { name: 'capacity', color: '#64748b', data: r.att.slice(0, n).map(() => r.cap) },
            ],
            yMax: Math.max(r.cap * 1.6, ...r.att) * 1.05,
            xLabel: `time → ${(r.att.length * r.dt).toFixed(0)} s`,
            fmtY: (v) => fmtK(v),
          });
        }
        function finish() {
          const r = result;
          const peak = Math.max(...r.att);
          setStat('rs-rc-peak', fmtK(peak) + '/s', peak > r.cap * 1.5 ? 'bad' : 'good');
          setStat('rs-rc-t99', r.t99 == null ? '> 150 s' : r.t99.toFixed(1) + ' s', r.t99 == null || r.t99 > 60 ? 'bad' : r.t99 > 25 ? 'warn' : 'good');
          setStat('rs-rc-waste', fmtK(r.wasted), r.wasted > r.N ? 'bad' : r.wasted > r.N * 0.2 ? 'warn' : 'good');
          setStat('rs-rc-resync', fmtK(Math.max(...r.ok)) + '/s', 'warn');
          const ideal = r.N / r.cap;
          const msg = {
            fixed: `Everyone hammers every second. Attempts stay far above capacity, half-finished handshakes waste CPU and <b>goodput collapses</b>. Ideal drain time would be ${ideal.toFixed(0)} s.`,
            expo: 'Backoff without jitter keeps clients <b>synchronized</b>: you can see waves at 1, 2, 4, 8, 16 s — each one overloads the fleet again.',
            jitter: 'Full jitter smears clients across the backoff window. Better — but if N ÷ window still exceeds capacity, the first seconds are still an overload.',
            shed: `Admission control: the server accepts at capacity and hands rejected clients a <b>future slot</b> (Retry-After). Goodput stays flat at capacity and recovery ≈ the ideal ${ideal.toFixed(0)} s.`,
            drain: 'Planned drain: the old gateway tells clients when to move, spread over 30 s. If capacity ≥ N ÷ 30 s, nobody ever sees an error.',
          }[r.strat];
          verdict('rs-rc-verdict', r.t99 != null && r.t99 <= Math.max(ideal * 1.3, 32) ? 'good' : r.t99 != null && r.t99 < 60 ? 'warn' : 'bad', msg);
        }
        function run() {
          label();
          result = simulate();
          shown = 0;
        }
        ctx.interval(() => {
          if (!result || shown >= result.att.length) return;
          shown = Math.min(result.att.length, shown + Math.ceil(result.att.length / 60));
          drawUpTo(shown);
          if (shown >= result.att.length) finish();
        }, 50);
        $('#rs-rc-run').addEventListener('click', run);
        ['#rs-rc-n', '#rs-rc-cap'].forEach((s) => $(s).addEventListener('input', label));
        $('#rs-rc-strat').addEventListener('change', run);
        label();
        run();
      }

      /* ---------------- Lab 3: fan-out & hot docs ---------------- */
      {
        const svg = $('#rs-fo-topo');
        const cv = $('#rs-fo-chart');
        const OWNER_CAP = 100000, GW_CAP = 1000000, G = 40, MSG = 120, NIC = 10e9 / 8;
        function compute() {
          const V = +$('#rs-fo-viewers').value, E = +$('#rs-fo-editors').value, r = +$('#rs-fo-rate').value, hz = +$('#rs-fo-hz').value;
          const tier = $('#rs-fo-tier').value, batch = +$('#rs-fo-batch').value, vpres = $('#rs-fo-vpres').value;
          $('#rs-fo-viewers-v').textContent = fmtK(V);
          $('#rs-fo-editors-v').textContent = E;
          $('#rs-fo-rate-v').textContent = r;
          $('#rs-fo-hz-v').textContent = hz + '/s';
          const opsIn = E * r;
          const presIn = E * 0.5 * Math.min(hz, 30); // cursors move ~half the time
          const vPresIn = vpres === 'each' ? V * 1 : 0;
          const stream = opsIn + presIn + vPresIn; // msgs/s produced for each subscriber
          const editorDeliv = Math.max(0, E - 1) * stream + opsIn; // + acks
          const viewerRate = batch > 0 ? Math.min(stream, 1000 / batch) : stream;
          const viewerDeliv = V * (viewerRate + (vpres === 'count' ? 0.2 : 0));
          const total = editorDeliv + viewerDeliv;
          const Gact = Math.max(1, Math.min(G, E + V));
          const inbound = opsIn + presIn + vPresIn;
          const ownerOut = tier === 'direct' ? total : stream * Gact + opsIn;
          const ownerLoad = ownerOut + inbound * 3; // inbound op = transform + durable commit, weigh it 3×
          const util = ownerLoad / OWNER_CAP;
          const perGw = tier === 'direct' ? 0 : total / Gact;
          const gwUtil = perGw / GW_CAP;
          const egress = total * MSG;
          const qOwner = util < 1 ? 4 / (1 - util) : Infinity;
          const qGw = gwUtil < 1 ? 2 / (1 - gwUtil) : Infinity;
          const p99 = 70 + batch + qOwner + (tier === 'direct' ? 0 : 3 + qGw);
          return { V, E, r, hz, tier, batch, vpres, opsIn, presIn, vPresIn, stream, total, ownerOut, util, perGw, gwUtil, egress, p99, Gact, rawPres: E * 0.5 * 30 };
        }
        function topo(m) {
          const col = (u) => (u >= 1 ? '#ef4444' : u > 0.7 ? '#eab308' : '#22c55e');
          const wid = (x) => Math.max(1, Math.min(14, Math.log10(1 + x) * 2.2));
          let s = '';
          s += `<rect x="20" y="95" width="150" height="60" rx="10" fill="#111a2e" stroke="${col(m.util)}" stroke-width="2.5"/>
            <text x="32" y="118">doc session server</text><text x="32" y="136">(OT owner)</text><text x="32" y="150" style="fill:${col(m.util)}">${Math.round(m.util * 100)}% busy</text>`;
          // clients
          s += `<rect x="700" y="22" width="180" height="56" rx="10" fill="#0f172a" stroke="#a78bfa"/><text x="712" y="44">✍️ ${m.E} editor${m.E > 1 ? 's' : ''}</text><text x="712" y="62">every op + cursors</text>`;
          s += `<rect x="700" y="110" width="180" height="118" rx="10" fill="#0f172a" stroke="#60a5fa"/><text x="712" y="132">👀 ${fmtK(m.V)} viewers</text><text x="712" y="150">${m.batch ? 'batched ' + m.batch + ' ms' : 'every op'}</text><text x="712" y="168">${m.vpres === 'count' ? 'presence: count' : 'presence: every cursor!'}</text>`;
          for (let i = 0; i < Math.min(60, Math.ceil(m.V / 800)); i++) s += `<circle cx="${715 + (i % 15) * 11}" cy="${185 + Math.floor(i / 15) * 10}" r="3" fill="#60a5fa88"/>`;
          if (m.tier === 'direct') {
            s += `<path class="rs-flow" d="M170 115 C 420 60, 520 50, 700 50" stroke="#a78bfa" stroke-width="${wid(m.total - m.V * 1)}" fill="none"/>`;
            s += `<path class="rs-flow" d="M170 135 C 420 160, 520 170, 700 168" stroke="${col(m.util)}" stroke-width="${wid(m.total)}" fill="none"/>`;
            s += `<text x="330" y="205" style="fill:${col(m.util)}">${fmtK(m.ownerOut)} writes/s straight from the owner</text>`;
            s += `<text x="330" y="223" style="fill:#94a3b8">(no gateway tier — S1–S3 style)</text>`;
          } else {
            const gws = 6;
            for (let i = 0; i < gws; i++) {
              const y = 10 + i * 36;
              s += `<path class="rs-flow" d="M170 125 C 260 125, 280 ${y + 14}, 360 ${y + 14}" stroke="#94a3b8" stroke-width="${wid(m.ownerOut / m.Gact)}" fill="none"/>`;
              s += `<rect x="360" y="${y}" width="120" height="28" rx="6" fill="#111a2e" stroke="${col(m.gwUtil)}"/><text x="370" y="${y + 18}">${i === gws - 1 ? 'gateway ' + m.Gact : 'gateway ' + (i + 1)}</text>`;
              s += `<path class="rs-flow" d="M480 ${y + 14} C 580 ${y + 14}, 600 ${i < 2 ? 50 : 168}, 700 ${i < 2 ? 50 : 168}" stroke="${col(m.gwUtil)}" stroke-width="${wid(m.perGw)}" fill="none" opacity=".8"/>`;
            }
            s += `<text x="185" y="246" style="fill:#94a3b8">owner → ${m.Gact} gateways: ${fmtK(m.ownerOut)} msgs/s · each gateway → ${fmtK(m.perGw)} msgs/s</text>`;
          }
          svg.innerHTML = s;
        }
        function update() {
          const m = compute();
          topo(m);
          setStat('rs-fo-owner', fmtK(m.ownerOut) + '/s', m.util >= 1 ? 'bad' : m.util > 0.7 ? 'warn' : 'good');
          setStat('rs-fo-util', Math.round(m.util * 100) + '%', m.util >= 1 ? 'bad' : m.util > 0.7 ? 'warn' : 'good');
          setStat('rs-fo-gw', m.tier === 'direct' ? 'n/a' : fmtK(m.perGw) + '/s', m.gwUtil >= 1 ? 'bad' : m.gwUtil > 0.7 ? 'warn' : 'good');
          setStat('rs-fo-tot', fmtK(m.total) + '/s');
          setStat('rs-fo-bw', (m.egress * 8 / 1e9 >= 1 ? (m.egress * 8 / 1e9).toFixed(1) + ' Gbps' : (m.egress * 8 / 1e6).toFixed(0) + ' Mbps'), m.egress > NIC ? 'bad' : '');
          setStat('rs-fo-p99', isFinite(m.p99) ? Math.round(m.p99) + ' ms' : '∞ (falling behind)', !isFinite(m.p99) ? 'bad' : m.p99 > 300 + m.batch ? 'warn' : 'good');
          const bars = [m.util * 100, m.gwUtil * 100, (m.egress / (m.tier === 'direct' ? NIC : NIC * m.Gact)) * 100].map((v) => Math.min(v, 400));
          sim.barChart(cv, {
            labels: ['owner CPU %', 'per-gateway CPU %', 'egress % of NIC'],
            values: bars,
            colors: [m.util, m.gwUtil, 0].map((u, i) => (i === 2 ? '#a78bfa' : u >= 1 ? '#ef4444' : u > 0.7 ? '#eab308' : '#22c55e')),
            yMax: Math.max(120, Math.max(...bars) * 1.1),
            fmt: (v) => Math.round(v) + '%',
          });
          const coal = `Presence coalescing turns ${fmtK(m.rawPres)} raw cursor events/s into ${fmtK(m.presIn)}/s.`;
          if (m.util >= 1) verdict('rs-fo-verdict', 'bad', `<b>The owner is saturated (${Math.round(m.util * 100)}%).</b> Its single event loop can't write ${fmtK(m.ownerOut)} msgs/s, so every editor in this doc lags further each second and lease renewals start missing. ${m.tier === 'direct' ? 'Switch to the <b>broadcast tier</b>.' : m.vpres === 'each' ? 'Viewer cursors make inbound load ∝ V — switch viewer presence to an <b>aggregate count</b>.' : 'Lower the presence rate or batch more.'} ${coal}`);
          else if (m.util > 0.7 || m.gwUtil > 0.7) verdict('rs-fo-verdict', 'warn', `Running hot: owner ${Math.round(m.util * 100)}%, gateways ${Math.round(m.gwUtil * 100)}%. One more spike (a paste, a cursor storm) tips it over. ${coal}`);
          else verdict('rs-fo-verdict', 'good', `Healthy. ${m.tier === 'broadcast' ? `The owner sends each op to ${m.Gact} gateways, not ${fmtK(m.V + m.E)} sockets.` : 'Direct fan-out is fine at this size.'} ${coal}`);
        }
        ['#rs-fo-viewers', '#rs-fo-editors', '#rs-fo-rate', '#rs-fo-hz'].forEach((s) => $(s).addEventListener('input', update));
        ['#rs-fo-tier', '#rs-fo-batch', '#rs-fo-vpres'].forEach((s) => $(s).addEventListener('change', update));
        update();
      }

      /* ---------------- Lab 4: slow-consumer backpressure ---------------- */
      {
        const cv = $('#rs-bp-canvas');
        let st = null;
        const label = () => {
          $('#rs-bp-bw-v').textContent = $('#rs-bp-bw').value + ' kbps';
          $('#rs-bp-ed-v').textContent = $('#rs-bp-ed').value;
        };
        function reset() {
          label();
          st = { t: 0, q: [], pres: 0, presT: 0, backlog: [], resyncs: 0, offlineUntil: -1, missed: 0, slow: [], fast: [], mem: [], opAcc: 0, prAcc: 0, peakMem: 0, running: true };
        }
        function step(dt) {
          const bwBytes = (+$('#rs-bp-bw').value * 1000) / 8;
          const E = +$('#rs-bp-ed').value, policy = $('#rs-bp-policy').value;
          const opRate = E * 1.5, prRate = E * 5, OP = 150, PR = 80;
          st.t += dt;
          const now = st.t;
          st.opAcc += opRate * dt; st.prAcc += prRate * dt;
          const newOps = Math.floor(st.opAcc), newPr = Math.floor(st.prAcc);
          st.opAcc -= newOps; st.prAcc -= newPr;
          const qBytes = () => st.q.reduce((a, x) => a + x.bytes, 0) + st.pres * PR;
          let fastLag = 0.05;
          let deliverOps = newOps, deliverPr = newPr;
          if (policy === 'block') {
            for (let i = 0; i < newOps; i++) st.backlog.push(now);
            if (qBytes() > 64 * 1024) { deliverOps = 0; deliverPr = 0; }
            else { deliverOps = st.backlog.length; st.backlog = []; }
            if (st.backlog.length) fastLag = now - st.backlog[0] + 0.05;
          }
          const offline = now < st.offlineUntil;
          if (offline) { st.missed += deliverOps * OP; }
          else {
            for (let i = 0; i < deliverOps; i++) st.q.push({ kind: 'op', bytes: OP, t: now });
            if (policy === 'unbounded' || policy === 'block') { for (let i = 0; i < deliverPr; i++) st.q.push({ kind: 'pr', bytes: PR, t: now }); }
            else { st.pres = Math.min(E, st.pres + deliverPr); }
            if (policy === 'compose' || policy === 'resync') {
              const raw = st.q.filter((x) => x.kind === 'op');
              if (raw.length > 50) {
                const comp = st.q.find((x) => x.kind === 'comp');
                const add = raw.reduce((a, x) => a + x.bytes, 0) * 0.35;
                const oldest = Math.min(...raw.map((x) => x.t), comp ? comp.t : Infinity);
                st.q = st.q.filter((x) => x.kind !== 'op' && x.kind !== 'comp');
                st.q.unshift({ kind: 'comp', bytes: (comp ? comp.bytes : 0) + add, t: oldest });
              }
            }
            // drain
            let budget = bwBytes * dt;
            while (budget > 0 && st.q.length) {
              const x = st.q[0];
              if (x.bytes <= budget) { budget -= x.bytes; st.q.shift(); } else { x.bytes -= budget; budget = 0; }
            }
            if (budget > 0 && st.pres > 0) { const n = Math.min(st.pres, Math.floor(budget / PR)); st.pres -= n; }
          }
          const opItems = st.q.filter((x) => x.kind !== 'pr');
          let slowLag = offline ? 0 : opItems.length ? now - opItems[0].t + 0.05 : 0.05;
          if (policy === 'resync' && !offline && slowLag > 5) {
            st.resyncs++;
            st.q = []; st.pres = 0; st.offlineUntil = now + 1.5; st.missed = 0;
            slowLag = 5;
          }
          if (policy === 'resync' && !offline && st.offlineUntil > 0 && now - st.offlineUntil < dt * 1.01 && now >= st.offlineUntil) {
            st.q.push({ kind: 'comp', bytes: Math.min(100 * 1024, st.missed * 0.35 + 2000), t: now }); // one delta (or snapshot)
          }
          const mem = qBytes() + st.backlog.length * OP;
          st.peakMem = Math.max(st.peakMem, mem);
          return { slowLag, fastLag, mem };
        }
        function tick() {
          if (!st || !st.running) return;
          let last;
          for (let i = 0; i < 5; i++) last = step(0.1);
          st.slow.push(last.slowLag); st.fast.push(last.fastLag); st.mem.push(last.mem);
          sim.lineChart(cv, {
            series: [
              { name: 'slow client lag (s)', color: '#f97316', data: st.slow },
              { name: 'fast clients lag (s)', color: '#60a5fa', data: st.fast },
            ],
            yMax: Math.max(6, ...st.slow, ...st.fast) * 1.1,
            xLabel: `t = ${st.t.toFixed(0)} s / 60 s`,
            fmtY: (v) => v.toFixed(1) + 's',
          });
          const policy = $('#rs-bp-policy').value;
          setStat('rs-bp-slow', last.slowLag.toFixed(1) + ' s', last.slowLag > 5 ? 'bad' : last.slowLag > 1 ? 'warn' : 'good');
          setStat('rs-bp-fast', last.fastLag.toFixed(2) + ' s', last.fastLag > 1 ? 'bad' : 'good');
          setStat('rs-bp-mem', sim.fmtBytes(last.mem), last.mem > 512 * 1024 ? 'bad' : last.mem > 128 * 1024 ? 'warn' : 'good');
          setStat('rs-bp-rs', String(st.resyncs), st.resyncs ? 'warn' : '');
          if (st.t >= 60) {
            st.running = false;
            const msg = {
              unbounded: `Unbounded: the slow client's lag and the server's memory grow <b>forever</b> (${sim.fmtBytes(st.peakMem)} for one socket after a minute — multiply by thousands of bad networks on a gateway). The user stares at a doc that is minutes old.`,
              block: '<b>Blocking write: everyone pays.</b> As soon as the slow socket\'s buffer fills, the owner stalls and the fast clients\' lag climbs with the slow one. One hotel Wi-Fi now controls the latency of the whole doc.',
              compose: 'Dropping stale cursors and composing queued ops shrinks what the slow client must download. If bandwidth covers the composed stream, lag stays bounded; if not, it still creeps up — you need a cut-off.',
              resync: `Bounded + resync: when lag passes 5 s the server drops the queue and the client reconnects, fetching <b>one</b> delta from the op log. Memory stays tiny, fast clients are untouched, and the slow client is never more than ~5 s behind (${st.resyncs} resync${st.resyncs === 1 ? '' : 's'}).`,
            }[policy];
            const cls = policy === 'resync' ? 'good' : policy === 'compose' ? 'warn' : 'bad';
            verdict('rs-bp-verdict', cls, msg);
          } else verdict('rs-bp-verdict', '', 'Running… watch the orange (slow) and blue (fast) lines.');
        }
        ctx.interval(tick, 100);
        $('#rs-bp-run').addEventListener('click', reset);
        ['#rs-bp-bw', '#rs-bp-ed'].forEach((s) => $(s).addEventListener('input', label));
        $('#rs-bp-policy').addEventListener('change', reset);
        reset();
      }
    },
  });
})();
