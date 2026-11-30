/* Module 20 — Real-World Architectures: what Google Docs, Wave, Figma, Notion, Fluid, Yjs apps and Paper chose and why */
(function () {
  const { c, sim } = CA;

  /* ------------------------------------------------------------------ */
  /* Data: requirement dimensions, systems, timeline                      */
  /* ------------------------------------------------------------------ */
  const DIMS = [
    { id: 'rich', name: 'Rich-text intention preservation', hint: 'two people type in the same paragraph' },
    { id: 'offline', name: 'Long offline / local-first editing', hint: 'hours or days disconnected' },
    { id: 'authority', name: 'Central authority (ACL, revoke, audit)', hint: 'server is the source of truth' },
    { id: 'objects', name: 'Huge graph of independent objects', hint: 'canvas layers, blocks, database rows' },
    { id: 'ops', name: 'Low operational complexity', hint: 'small team, few moving parts' },
    { id: 'selfhost', name: 'Serverless / P2P / self-hostable', hint: 'no vendor-run central brain' },
    { id: 'history', name: 'Cheap exact history and undo', hint: 'version list, restore, audit' },
    { id: 'scale', name: 'Many editors on one document', hint: 'hot docs, 100+ live cursors' },
  ];
  // scores 0-5 are EDITORIAL JUDGEMENT about the architecture family, not benchmarks
  const SYS = [
    { id: 'docs', name: 'Google Docs', color: '#60a5fa', fam: 'Central-server OT (Jupiter lineage)',
      s: { rich: 5, offline: 3, authority: 5, objects: 2, ops: 2, selfhost: 0, history: 4, scale: 3 },
      why: 'One server-side authority orders and transforms every op, so ACL checks, revocation, history and search all hang off one linear log. Excellent for rich text; hard to run (stateful owners, fencing) and not P2P.',
      pub: ['OT with server-side transformation (Google Drive blog, 2010)', 'Zanzibar ACLs for Drive (ATC 2019 paper)', 'Canvas-based rendering since 2021 (Workspace Updates)'],
      inf: ['Per-doc owner process with lease + epoch', 'Op log in Bigtable / Spanner-like store', 'Snapshots in blob storage'] },
    { id: 'wave', name: 'Google Wave / Apache Wave', color: '#f472b6', fam: 'Jupiter-style OT + federation',
      s: { rich: 4, offline: 1, authority: 3, objects: 2, ops: 1, selfhost: 3, history: 4, scale: 1 },
      why: 'Wave generalised OT to a tree of documents (wavelets) and added server-to-server federation. Brilliant research, but the federated protocol multiplied complexity and every wavelet needed a host server to order ops.',
      pub: ['OT whitepaper + open-sourced code (Apache Wave)', 'Federation protocol (XMPP-based)', 'Product shut down 2010–2012'],
      inf: ['Production scaling numbers were never published'] },
    { id: 'figma', name: 'Figma', color: '#34d399', fam: 'Central server, last-writer-wins per property',
      s: { rich: 2, offline: 2, authority: 5, objects: 5, ops: 3, selfhost: 0, history: 4, scale: 4 },
      why: 'A design file is a tree of objects with properties, not a text stream. Merge per (object, property) with the server as arbiter: trivial to reason about, tiny metadata, no tombstones. Weak at rich text inside one text node.',
      pub: ['"How Figma\'s multiplayer technology works" (2019): inspired by CRDTs but server-authoritative', 'Fractional indexing for child order', 'Journal + checkpoint design (2022 reliability post)'],
      inf: ['Exact shard / hosting topology beyond the posts'] },
    { id: 'notion', name: 'Notion', color: '#fbbf24', fam: 'Block graph, server-authoritative transactions',
      s: { rich: 3, offline: 3, authority: 5, objects: 4, ops: 3, selfhost: 0, history: 3, scale: 2 },
      why: 'Everything is a block; a transaction touches a handful of blocks and the server validates and persists it. Workspace is the natural shard key. Text inside a block needs a finer merge than block-level, which is where Notion has leaned on CRDT ideas for offline.',
      pub: ['Postgres sharded by workspace id (2021 and 2023 sharding posts)', 'Block / transaction data model', 'Offline mode using CRDTs for text (2025 engineering post)'],
      inf: ['How online text conflicts are resolved in the browser today', 'Real-time fan-out topology'] },
    { id: 'fluid', name: 'Microsoft Fluid / Loop', color: '#a78bfa', fam: 'Total-order broadcast + client-side merge',
      s: { rich: 3, offline: 3, authority: 4, objects: 4, ops: 3, selfhost: 3, history: 3, scale: 4 },
      why: 'The service is deliberately dumb: it assigns a sequence number and broadcasts. Merge logic lives in client-side distributed data structures (SharedString, SharedMap, SharedTree). Cheap, scalable service; clients carry the complexity.',
      pub: ['Open-source framework and reference service (Routerlicious)', 'Azure Fluid Relay', 'Summaries (snapshots) written by a summarizer client'],
      inf: ['Exactly which Microsoft 365 surfaces use which layer'] },
    { id: 'yjs', name: 'Yjs / Automerge apps', color: '#fb923c', fam: 'Sequence CRDT, peer or relay sync',
      s: { rich: 4, offline: 5, authority: 1, objects: 4, ops: 4, selfhost: 5, history: 2, scale: 3 },
      why: 'Any replica can edit and merge in any order, so offline and P2P are free and the server can be a dumb relay. The costs are metadata, tombstones and weak central authority: revocation and audit must be added on top.',
      pub: ['YATA algorithm and Yjs docs', 'Providers: y-websocket, y-webrtc, Hocuspocus', 'Automerge 2 (Rust core) from Ink & Switch'],
      inf: ['Which commercial products run it at what scale (varies, often undisclosed)'] },
    { id: 'paper', name: 'Dropbox Paper', color: '#38bdf8', fam: 'Etherpad / Hackpad lineage OT',
      s: { rich: 4, offline: 2, authority: 4, objects: 2, ops: 3, selfhost: 0, history: 3, scale: 2 },
      why: 'Paper grew from Dropbox\'s 2014 Hackpad acquisition, and Hackpad descended from Etherpad, a server-ordered OT editor. Plausibly the same family as Docs, glued to Dropbox identity, sharing and storage.',
      pub: ['Hackpad acquisition (2014)', 'Etherpad was a server-ordered OT editor'],
      inf: ['Current internals: Dropbox has published little on the Paper sync engine'] },
  ];
  const PRESETS = {
    docs: { name: '📄 Google-Docs-like', w: { rich: 3, offline: 1, authority: 3, objects: 0, ops: 1, selfhost: 0, history: 2, scale: 2 } },
    canvas: { name: '🎨 Design canvas', w: { rich: 0, offline: 1, authority: 2, objects: 3, ops: 1, selfhost: 0, history: 2, scale: 3 } },
    local: { name: '📴 Local-first notes', w: { rich: 2, offline: 3, authority: 0, objects: 2, ops: 2, selfhost: 3, history: 1, scale: 0 } },
    wiki: { name: '🏢 Enterprise wiki', w: { rich: 2, offline: 0, authority: 3, objects: 3, ops: 2, selfhost: 0, history: 3, scale: 1 } },
  };
  // conf: P = public source, R = widely reported, I = inferred (not confirmed by the company)
  const TL = [
    { y: 2005, t: 'Writely launches', d: 'Upstartle ships a web word processor. Collaboration is real but coarse: shared documents, not keystroke-level merging.', conf: 'P', tr: 'product' },
    { y: 2006, t: 'Google buys Writely; Docs & Spreadsheets', d: 'Acquired March 2006. Spreadsheets arrives June; both are branded Google Docs & Spreadsheets in October.', conf: 'P', tr: 'product' },
    { y: 2009, t: 'Google Wave announced; Docs offline via Gears', d: 'Wave (I/O, May 2009) introduces production OT with server-side transform and an OT whitepaper. Gears-based offline for Docs appears the same year and is later retired.', conf: 'P', tr: 'protocol' },
    { y: 2010, t: 'New Docs editor: real-time, character by character', d: 'Announced April 2010 with a rebuilt editor and OT-based real-time collaboration, widely reported to reuse the Wave team\'s ideas. Wave development is stopped in August.', conf: 'R', tr: 'protocol' },
    { y: 2010.5, t: 'BrowserChannel transport (observable)', d: 'The browser talks to the server over long-lived HTTP channels from the Closure library (BrowserChannel) rather than WebSocket. Visible in the network tab; the library is open source.', conf: 'P', tr: 'infra' },
    { y: 2012, t: 'Drive; Wave becomes Apache Wave; Spanner paper', d: 'Docs moves under Drive (April). Wave is handed to Apache. The Spanner paper (OSDI) is published, though it describes F1/Ads, not Docs.', conf: 'P', tr: 'infra' },
    { y: 2014, t: 'Suggesting mode, Quickoffice, offline in Chrome', d: 'Suggestions become tracked ops layered on the doc (see module 15). Offline editing returns as a Chrome-based feature.', conf: 'R', tr: 'product' },
    { y: 2016, t: 'Per-doc owner, leases, snapshots (inferred)', d: 'A stateful per-document owner with leases and epochs is the standard way to build this; Google has not published Docs internals, so this module treats it as the likely shape.', conf: 'I', tr: 'infra' },
    { y: 2019, t: 'Zanzibar paper', d: 'Google\'s global authorization system names Drive among its clients. Relation tuples, zookies and the new-enemy problem are public.', conf: 'P', tr: 'infra' },
    { y: 2021, t: 'Canvas-based rendering', d: 'Docs announces a move from DOM to canvas rendering for fidelity and performance. Rendering only; the collaboration protocol is unchanged as far as is public.', conf: 'P', tr: 'product' },
    { y: 2023, t: 'Storage on Spanner / Bigtable (inferred)', d: 'Op log and metadata on Spanner or Bigtable with blob snapshots is consistent with DESIGN.md, but not confirmed for Docs by Google.', conf: 'I', tr: 'infra' },
  ];
  const TRL = { product: 'D', protocol: 'T', infra: 'I' };
  const CONF = { P: ['public', '#34d399'], R: ['widely reported', '#fbbf24'], I: ['inferred', '#f87171'] };

  /* ------------------------------------------------------------------ */
  /* Code samples                                                         */
  /* ------------------------------------------------------------------ */
  const CODE = {
    figma: `
// Figma-style: the server is the arbiter; merge unit = (objectId, property).
// Public idea from "How Figma's multiplayer technology works"; code is a sketch.
class FileServer {
  constructor() { this.objects = new Map(); this.rev = 0; }
  apply(change, clientId) {
    const { id, prop, value, parent, index } = change;
    this.rev++;                                  // server order = tie-break
    const obj = this.objects.get(id) ?? { props: {}, parent: null, pos: null };
    if (prop) obj.props[prop] = { value, rev: this.rev, by: clientId };  // last writer wins
    if (parent !== undefined) {
      if (this.wouldCycle(id, parent)) return { reject: 'cycle' };       // server enforces tree invariant
      obj.parent = parent; obj.pos = index;      // fractional index string, e.g. "a0V"
    }
    this.objects.set(id, obj);
    return { ack: this.rev, broadcast: change };
  }
}`,
    fluid: `
// Fluid-style service: total-order broadcast, NO transformation on the server.
// The clients merge (SharedString, SharedMap, SharedTree).
async function onSubmit(docId, clientId, clientSeq, refSeq, contents) {
  const seq = await log.append(docId, { clientId, clientSeq, refSeq, contents }); // Kafka/log
  broadcast(docId, { seq, minSeq: minRefSeq(docId), clientId, refSeq, contents });
}
// Client rule: an op is applied relative to the state at refSeq, then rebased
// over everything sequenced after refSeq. All clients converge because they
// see the same sequence and run the same deterministic merge.`,
    yjs: `
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';

const doc = new Y.Doc();
const text = doc.getText('body');
new WebsocketProvider('wss://relay.example.com', 'doc-42', doc);   // relay only forwards updates

text.insert(0, 'Hello');                       // local edit, works offline
const update = Y.encodeStateAsUpdate(doc);     // binary update, mergeable in any order
const sv = Y.encodeStateVector(doc);           // "what I already have" for cheap catch-up`,
    go: `
// Google-Docs-like central OT loop (sketch): one goroutine owns one document.
func (o *Owner) run() {
    for msg := range o.inbox {                  // serialises everything for this doc
        if !o.acl.CanEdit(msg.User) { msg.reply(ErrDenied); continue }
        if seen, ok := o.dedupe[msg.ClientID][msg.Seq]; ok { msg.reply(seen); continue }
        op := msg.Op
        for _, h := range o.log[msg.BaseRev:] { // transform against concurrent ops
            op = Transform(op, h.Op)
        }
        rev := o.store.Append(o.docID, o.epoch, op) // fenced write; ack only after durable
        o.dedupe[msg.ClientID][msg.Seq] = rev
        o.fanout(op, rev)
        msg.reply(Ack{Rev: rev})
    }
}`,
    py: `
def pick_architecture(req):
    """Rule-of-thumb decision function used in the interview (not a law)."""
    if req.get("p2p") or req.get("no_central_server"):
        return "sequence CRDT (Yjs/Automerge) + relay"
    if req["unit"] == "object_graph":
        if req.get("rich_text_inside_object"):
            return "server-authoritative LWW per property + text CRDT/OT inside the text node"
        return "server-authoritative LWW per (object, property), fractional indexing"
    if req.get("long_offline") and not req.get("central_acl"):
        return "CRDT with server for auth/persistence"
    return "central-server OT (or Fluid-style client merge if you want a dumb service)"`,
  };

  CA.register({
    id: 'real-world-architectures',
    section: 'global',
    order: 200,
    title: 'Real-World Architectures',
    level: 'Expert',
    minutes: 35,
    labs: 3,
    tags: ['google docs', 'wave', 'figma', 'notion', 'fluid', 'yjs', 'paper', 'case study'],
    summary: 'What Google Docs, Wave, Figma, Notion, Microsoft Fluid, Yjs apps and Dropbox Paper chose, why, and which parts are public versus inferred.',
    render(root, ctx) {
      const S = (id) => SYS.find((x) => x.id === id);
      root.innerHTML = `
<style>
.m-real-world-architectures .rw-conf{display:inline-block;font-size:.68rem;padding:0 .4rem;border-radius:9px;border:1px solid;margin-left:.3rem;white-space:nowrap}
.m-real-world-architectures .rw-req{display:grid;grid-template-columns:minmax(210px,1.3fr) 1fr 70px;gap:.4rem .6rem;align-items:center;margin:.15rem 0}
.m-real-world-architectures .rw-req .small{line-height:1.2}
.m-real-world-architectures .rw-bars{margin-top:.6rem}
.m-real-world-architectures .rw-bar{display:grid;grid-template-columns:170px 1fr 54px;gap:.5rem;align-items:center;margin:.25rem 0;font-size:.85rem;cursor:pointer;padding:.1rem .2rem;border-radius:6px}
.m-real-world-architectures .rw-bar.sel{background:rgba(96,165,250,.12)}
.m-real-world-architectures .rw-track{height:16px;border-radius:8px;background:rgba(255,255,255,.07);overflow:hidden}
.m-real-world-architectures .rw-fill{height:100%;border-radius:8px;transition:width .35s}
.m-real-world-architectures .rw-card{border:1px solid rgba(255,255,255,.12);border-radius:10px;padding:.7rem .9rem;margin-top:.6rem;background:rgba(255,255,255,.03)}
.m-real-world-architectures .rw-card h4{margin:0 0 .3rem}
.m-real-world-architectures .rw-card ul{margin:.2rem 0 .3rem 1.1rem;padding:0}
.m-real-world-architectures .rw-tl{position:relative;height:96px;margin:.6rem 0 .2rem}
.m-real-world-architectures .rw-tl-line{position:absolute;left:0;right:0;top:48px;height:3px;background:rgba(255,255,255,.18)}
.m-real-world-architectures .rw-dot{position:absolute;top:38px;width:22px;height:22px;margin-left:-11px;border-radius:50%;border:2px solid;cursor:pointer;background:#0f172a;display:flex;align-items:center;justify-content:center;font-size:.6rem}
.m-real-world-architectures .rw-dot.sel{box-shadow:0 0 0 4px rgba(96,165,250,.35);transform:scale(1.2)}
.m-real-world-architectures .rw-yr{position:absolute;top:70px;font-size:.68rem;color:#94a3b8;margin-left:-14px}
.m-real-world-architectures .rw-now{position:absolute;top:8px;width:2px;height:80px;background:#f59e0b;opacity:.8}
.m-real-world-architectures .rw-box{display:grid;grid-template-columns:1fr 1fr;gap:.6rem}
@media(max-width:800px){.m-real-world-architectures .rw-box{grid-template-columns:1fr}.m-real-world-architectures .rw-bar{grid-template-columns:110px 1fr 48px}}
.m-real-world-architectures .rw-lane{border:1px solid rgba(255,255,255,.12);border-radius:10px;padding:.6rem .8rem;background:rgba(255,255,255,.03)}
.m-real-world-architectures .rw-lane h4{margin:0 0 .3rem;font-size:.9rem}
.m-real-world-architectures .rw-res{font-family:ui-monospace,monospace;font-size:1.05rem;padding:.3rem .5rem;border-radius:6px;background:rgba(0,0,0,.3);min-height:1.6em;word-break:break-all}
.m-real-world-architectures .rw-note{font-size:.8rem;color:#94a3b8;margin-top:.3rem}
.m-real-world-architectures .rw-lose{color:#f87171}.m-real-world-architectures .rw-keep{color:#34d399}
</style>

<h2>1. One problem, six answers</h2>
<p>Every system in this course so far followed <b>one</b> design (DESIGN.md S0 → S5: central OT, per-doc owner, op log). Real companies solved the same "many people, one thing" problem differently, because their <b>unit of merge</b> differs.</p>
${c.table(['System', 'Unit being edited', 'Who orders changes', 'Merge happens', 'Family'], [
  ['Google Docs', 'characters in a rich-text doc', 'central server (per-doc owner)', 'on the server (transform)', 'OT, Jupiter lineage'],
  ['Google Wave', 'tree of documents (wavelets)', 'wavelet host server', 'on the host (transform)', 'OT + federation'],
  ['Figma', 'properties of objects in a tree', 'central multiplayer server', 'server picks the last writer', 'LWW per property'],
  ['Notion', 'blocks and their properties', 'server validates transactions', 'server (online); CRDT text (offline)', 'block graph'],
  ['Microsoft Fluid', 'distributed data structures', 'service stamps a sequence number', 'on every client', 'total-order broadcast'],
  ['Yjs / Automerge apps', 'any replicated type', 'nobody (causal order)', 'on every replica', 'sequence CRDT'],
  ['Dropbox Paper', 'characters in a rich-text doc', 'server (Etherpad lineage)', 'on the server', 'OT'],
])}
${c.callout('key', 'How to read the facts', `Each claim in this module is tagged: <span class="rw-conf" style="color:#34d399;border-color:#34d399">public</span> = the company or its open-source code says so, <span class="rw-conf" style="color:#fbbf24;border-color:#fbbf24">widely reported</span> = credible press / talks, <span class="rw-conf" style="color:#f87171;border-color:#f87171">inferred</span> = our reasoning from the outside. <b>Google has not published Docs internals</b>: the rest of the course shows a design consistent with the public facts, not a leaked blueprint.`)}
${c.stats([
  { label: 'Architectures compared', value: '7' },
  { label: 'Merge units', value: 'chars · props · blocks' },
  { label: 'Ordering models', value: 'server · broadcast · causal', tone: 'good' },
  { label: 'Fully public internals', value: 'Wave, Fluid, Yjs', tone: 'warn' },
])}

<h2>2. Pick your requirements, see which approach fits</h2>
<p>Set how much each requirement matters (0 = ignore, 3 = critical). The bars show the weighted fit of each architecture family. Scores are <b>editorial judgement</b> about the design family, not benchmarks; click a bar for the reasoning and what is public.</p>
${c.lab('Requirements → architecture matcher', 'Drag the sliders or use a preset. Watch the winner flip: a design canvas favours Figma-style LWW, local-first notes favour CRDTs, a Docs-like product favours server OT. Click a system for its card.', `
<div class="controls" id="rw-presets" style="flex-wrap:wrap;gap:.4rem">
  ${Object.keys(PRESETS).map((k) => `<button class="btn btn-sm" id="rw-p-${k}">${PRESETS[k].name}</button>`).join('')}
  <button class="btn btn-ghost btn-sm" id="rw-p-reset">Reset</button>
</div>
<div id="rw-reqs">
  ${DIMS.map((d) => `<div class="rw-req"><div><b>${d.name}</b><div class="small muted">${d.hint}</div></div>
    <input type="range" id="rw-w-${d.id}" min="0" max="3" step="1" value="1"><span class="control-val" id="rw-wv-${d.id}">1</span></div>`).join('')}
</div>
<div class="rw-bars" id="rw-bars"></div>
<div class="rw-card" id="rw-card"></div>
<div class="small muted" id="rw-verdict" style="margin-top:.5rem"></div>`)}
${c.callout('tip', 'The interview move', 'Never say "use OT" or "use CRDT". Say: <i>"The unit of merge is X, we need central authority Y, offline is Z, so I would choose …"</i>. Requirements first, algorithm second.')}

<h2>3. Google Docs and Wave: central OT, taken to production</h2>
<p>Wave (2009) proved that server-side OT with a Jupiter-style client protocol could drive a real product; the 2010 Docs editor brought it to documents. The choices behind Docs are the ones the rest of this course builds:</p>
${c.steps([
  { title: 'One authority per document', html: 'Clients are allowed to be wrong; the server is not. It linearises edits, transforms against concurrent ones and acks (<a href="#/operational-transformation">module 9</a>). <span class="rw-conf" style="color:#34d399;border-color:#34d399">public idea</span>' },
  { title: 'Clients stay responsive', html: 'Apply locally at once, keep at most one op in flight plus a buffer (awaiting-ack / awaiting-with-buffer). <span class="rw-conf" style="color:#34d399;border-color:#34d399">public (Wave/Jupiter)</span>' },
  { title: 'Transport is boring HTTP', html: 'Long-lived BrowserChannel requests from the Closure library, not WebSocket; visible in the browser network tab. <span class="rw-conf" style="color:#34d399;border-color:#34d399">observable</span>' },
  { title: 'Identity and ACLs are a separate global service', html: 'Zanzibar answers "can alice edit doc-42?" with consistency tokens (zookies). <span class="rw-conf" style="color:#34d399;border-color:#34d399">public</span> See <a href="#/permissions-sharing">module 14</a>.' },
  { title: 'Storage, owners, leases', html: 'Per-doc owner with leases and epochs, op log plus snapshots. <span class="rw-conf" style="color:#f87171;border-color:#f87171">inferred</span> See <a href="#/collab-server-scaling">module 7</a> and <a href="#/storage-oplog-snapshots">module 8</a>.' },
])}
${c.tabs([
  { label: 'Go: owner loop', html: c.code(CODE.go, { lang: 'go', title: 'owner.go — the Docs-like core' }) },
  { label: 'Why Wave failed as a product', html: `<ul>
    <li><b>Federation</b>: every wavelet had a host server that ordered its ops; cross-server ordering and trust multiplied failure modes.</li>
    <li><b>Product</b>: a new metaphor (email + chat + doc) nobody asked for. The tech survived, the product did not.</li>
    <li><b>Lesson</b>: the algorithm was fine; the scope was not. Docs kept the OT core and dropped federation.</li>
  </ul><p class="small muted">Public: Wave shutdown announcement (2010) and Apache Wave project. Reasons are widely discussed, not a company post-mortem.</p>` },
])}

<h2>4. Figma: central server, last-writer-wins per property</h2>
<p>A design file is a tree of objects. Figma's public 2019 post says the system is <b>inspired by CRDTs but is not one</b>: the server is the single authority, so it can drop most of the CRDT machinery.</p>
${c.diagram(`
   Document = { objectId -> { prop -> value } }          (merge unit: objectId + prop)

   Alice: rect7.fill = red    ┐
   Bob:   rect7.x    = 40     ├── no conflict, different properties
   Bob:   rect7.fill = blue   ┘   same property: LAST ARRIVAL AT SERVER wins

   Children order: fractional index "a0V" between "a0" and "a1" -> no re-numbering
   Reparenting:   server rejects changes that would create a cycle
   Persistence:   write-ahead journal  +  periodic checkpoint to blob storage`, 'Public design from "How Figma\'s multiplayer technology works" (2019) and the 2022 reliability post.')}
${c.tabs([
  { label: 'JS: server apply()', html: c.code(CODE.figma, { lang: 'js', title: 'figma-style server (sketch)' }) },
  { label: 'Why not OT / full CRDT', html: `<ul>
    <li>No tombstones for deleted objects once the server has seen the delete: <b>small metadata</b>.</li>
    <li>Property-level merge has no "intention" problem: a colour is a colour.</li>
    <li>Central server gives <b>ACLs, undo, history</b> cheaply (<a href="#/version-history-undo">module 13</a>).</li>
    <li>Cost: concurrent edits <i>inside one text node</i> are not merged character by character the way Docs does.</li>
  </ul>` },
])}

<h2>5. Notion, Fluid / Loop, Yjs apps, Paper</h2>
${c.tabs([
  { label: 'Notion', html: `<p><b>Public:</b> everything is a block; a user action becomes a transaction of block operations the server validates and persists. Postgres is sharded by <b>workspace id</b> (the 2021 sharding post describes 480 logical shards over 32 machines, later re-sharded). Offline mode (2025 post) uses CRDT ideas for text.</p>
    <p><b>Inferred:</b> how simultaneous online typing inside one block is merged, and the real-time fan-out topology. <a href="#/database-at-every-stage">Module 6</a> shows why workspace-style keys give cheap isolation.</p>` },
  { label: 'Microsoft Fluid / Loop', html: `<p><b>Public:</b> the service sequences ops and broadcasts; merging lives in client-side distributed data structures. A summarizer client periodically writes snapshots so cold clients do not replay everything. Open source (Routerlicious) and available as Azure Fluid Relay.</p>
    ${c.code(CODE.fluid, { lang: 'js', title: 'fluid-style service (sketch)' })}
    <p><b>Why it is attractive:</b> the service is stateless-ish and cheap to scale; <b>cost:</b> every client library must implement the same deterministic merge, so bugs live in clients you cannot hot-fix.</p>` },
  { label: 'Yjs / Automerge apps', html: `<p><b>Public:</b> Yjs implements YATA, a sequence CRDT with a compact binary update format and state vectors (<a href="#/crdts">module 10</a>). Providers include WebSocket, WebRTC and Hocuspocus. Automerge (Ink &amp; Switch) has a Rust core and a local-first philosophy.</p>
    ${c.code(CODE.yjs, { lang: 'js', title: 'yjs-client.js' })}
    <p><b>Trade-offs:</b> offline and P2P are free; central ACL, audit and "who typed this" need extra layers; metadata grows with edit history unless garbage-collected.</p>` },
  { label: 'Dropbox Paper', html: `<p><b>Public:</b> Paper began with Dropbox's 2014 acquisition of Hackpad; Etherpad, Hackpad's ancestor, was a server-ordered OT editor.</p>
    <p><b>Inferred:</b> Paper's current sync engine is in the same family as Docs (server-ordered OT) integrated with Dropbox identity and sharing. Dropbox has published little about it, so treat any detail beyond this as speculation.</p>` },
])}
${c.callout('warn', 'Linear and friends', 'Linear is often grouped with "CRDT apps" but its publicly described sync engine is a <b>server-ordered object graph with optimistic local state</b>, closer to Figma/Notion than to Yjs. Always check the primary source before using a company as an example in an interview.')}

<h2>6. Conflict playground: same collision, different architectures</h2>
<p>Run the same conflict through three merge strategies. The text cases use real, tiny implementations; the lesson is that <b>the strategy decides what "correct" means</b>.</p>
${c.lab('Same conflict, three strategies', 'Pick a scenario and who reaches the server first. OT transforms, LWW overwrites, and a sequence CRDT interleaves by identity. Watch what each preserves or loses.', `
<div class="controls">
  <label>Scenario <select id="rw-cf-sc">
    <option value="ins">Both insert at position 5 of "Hello world"</option>
    <option value="prop">Both set the same property (fill colour)</option>
    <option value="delins">Alice deletes "world", Bob types inside it</option>
    <option value="move">Alice moves A into B while Bob moves B into A</option>
  </select></label>
  <label>Server sees first <select id="rw-cf-first"><option value="a">Alice</option><option value="b">Bob</option></select></label>
  <button class="btn btn-primary btn-sm" id="rw-cf-run">Run</button>
</div>
<div class="rw-box" style="grid-template-columns:repeat(3,1fr)" id="rw-cf-out"></div>
<div class="rw-note" id="rw-cf-note"></div>`)}

<h2>7. A timeline of Google Docs evolution</h2>
<p>Click a milestone. Colour of the ring shows how well-sourced it is. Everything tagged <i>inferred</i> is reasoning, not disclosure.</p>
${c.lab('Google Docs evolution timeline', 'Drag the slider through 2005 → 2023 or click a dot. Filter by track to separate product milestones from protocol and infrastructure ones.', `
<div class="controls">
  <label>Year <input type="range" id="rw-tl-y" min="0" max="${TL.length - 1}" step="1" value="3" style="width:300px"><span class="control-val" id="rw-tl-yv"></span></label>
  <label>Track <select id="rw-tl-tr"><option value="all">all</option><option value="product">product</option><option value="protocol">protocol</option><option value="infra">infrastructure</option></select></label>
  <label><input type="checkbox" id="rw-tl-inf" checked> show inferred events</label>
</div>
<div class="rw-tl" id="rw-tl"></div>
<div class="rw-card" id="rw-tl-card"></div>`)}
${c.table(['What you can verify yourself', 'How'], [
  ['Transport is BrowserChannel-style long-lived HTTP', 'Open DevTools → Network while editing a doc; look for repeated <code>bind</code> / <code>save</code> requests'],
  ['Server-side OT', 'Google Drive blog post on the 2010 editor; Wave OT whitepaper'],
  ['Authorization model', 'Zanzibar paper, USENIX ATC 2019'],
  ['Wave internals', 'Apache Wave source code and the original protocol docs'],
])}

${c.details('Scale lens: how each family behaves from S0 → S5', c.table(['Stage', 'Central OT (Docs)', 'LWW + server (Figma)', 'Sequencer (Fluid)', 'CRDT relay (Yjs)'], [
  ['S0–S1 (1 server)', 'one process transforms; trivial', 'one process, in-memory map', 'one log, trivial', 'relay forwards updates'],
  ['S2 (10K editors)', 'shard docs by hash; owner per doc', 'one process per file', 'partition by doc', 'rooms per doc; sticky routing'],
  ['S3–S4 (stateful tier)', 'leases, epochs, fencing, failover', 'journal + checkpoint; resume on another node', 'durable log (Kafka-like), summarizer', 'persist merged state; GC / compaction'],
  ['S5 (global)', 'home region per doc, Spanner-like ACL/meta', 'regional multiplayer servers per file', 'regional relay', 'edge relays; any replica can edit'],
]))}

<h2>8. Mock interview: "Why didn't you just use a CRDT?"</h2>
${c.dialogue([
  { who: 'i', text: 'Figma and many local-first apps use CRDT-ish designs. Why is your doc editor central-server OT?' },
  { who: 'bad', text: 'OT is the old way and CRDTs are the modern way, but Google Docs uses OT, so we use OT.' },
  { who: 'note', text: 'Appeal to authority; no requirements. Also Figma is not a CRDT.' },
  { who: 'c', text: 'Three requirements drive it. First, rich text where intent matters. Second, the server must be the authority for ACLs, revocation, audit and history, which we already need. Third, clients are browsers with short offline windows. With a central server I get a linear log, cheap versioning and no tombstone growth. If you told me offline-for-days or P2P were first-class, I would switch to a sequence CRDT with a relay.' },
  { who: 'good', text: 'Requirement-first, names the trade, states the condition that flips the decision.' },
  { who: 'i', text: 'Figma is "inspired by CRDTs" yet has a central server. So is the server not needed?' },
  { who: 'c', text: 'It is exactly why they could simplify: with a central arbiter, last-writer-wins per property is enough, and deleted objects need no tombstones. Their unit is a property, not a character. I would not copy that for paragraph text, but I would use it for non-text parts of a doc: table cell styles, page setup, image attributes.' },
  { who: 'i', text: 'Fluid has a dumb service that only sequences. Why not that, to avoid server-side transforms?' },
  { who: 'c', text: 'It moves complexity to clients: every platform must ship the identical deterministic merge, and a bug cannot be hot-fixed on the server. For Docs with web, mobile and many embedded surfaces, I prefer fixing in one place. For an SDK sold to many app teams, Fluid\'s trade is right.' },
  { who: 'note', text: 'Staff signal: you evaluate the <b>deployment model</b> (who can fix bugs), not just the algorithm.' },
  { who: 'i', text: 'How sure are you Docs works like this?' },
  { who: 'c', text: 'The OT approach, BrowserChannel transport and Zanzibar are public. The owner/lease storage layout is my inference from the requirements. I would say that in the interview rather than pretend to know internals.' },
], 'Interview: choosing between OT, LWW, CRDT and sequencing services')}

<h2>9. Failure scenarios in the alternatives</h2>
${c.scenario({
  title: 'The CRDT document that grew to 40 MB',
  severity: 'high',
  context: 'A team ships a Yjs-based editor with persistent storage. A year later, long-lived docs with heavy edit churn take seconds to load on mobile.',
  symptoms: ['Binary update size is 50× the visible text', 'Cold open memory spikes', 'Syncing a new client transfers the whole history'],
  rootCause: 'Sequence CRDTs keep metadata (ids, tombstones) for every character ever typed. Garbage collection is only safe once all replicas have seen a deletion, and the app disabled it to keep undo and history.',
  impact: 'Slow open, battery drain, support tickets from the largest (most valuable) docs.',
  solutions: [
    { name: 'Server-side compaction and snapshot rollover', how: 'The server merges updates into a fresh snapshot periodically and serves state-vector diffs; old tombstones are GC\'d with a "no replicas older than X" rule.', pros: ['Bounded open cost', 'Works with relays'], cons: ['Replicas older than the cutoff must resync from scratch', 'Needs a central coordinator you said you did not want'], when: 'Docs live for years; server exists anyway.' },
    { name: 'Chunk large docs', how: 'Split into sub-documents (per page or section) with separate CRDT instances.', pros: ['Parallel load', 'Bounded per-chunk metadata'], cons: ['Cross-chunk moves are hard'], when: 'Docs that are naturally sectioned.' },
    { name: 'Hybrid: CRDT online, server log offline', how: 'Use a central ordered log and keep CRDT only for rare long offline merges.', pros: ['Best of both'], cons: ['Two merge paths to test'], when: 'Offline is an edge case, not the core.' },
  ],
  takeaway: 'CRDT metadata is the price of decentralisation. If you have a server anyway, use it to compact.',
})}
${c.scenario({
  title: 'Last-writer-wins eats a designer\'s work',
  severity: 'medium',
  context: 'A canvas app merges at property level with a central server. Two people recolour and resize the same frame; one also reparents a group.',
  symptoms: ['A frame ends up inside its own child (cycle)', 'Someone\'s colour change vanishes without a trace', 'Undo restores a stale value'],
  rootCause: 'Independent property writes are safe, but invariants spanning objects (tree shape, z-order, auto-layout) are not. Plain LWW cannot enforce them, and "undo" that restores a remembered value ignores later writes.',
  impact: 'Corrupted file structure and unexplained lost edits.',
  solutions: [
    { name: 'Server enforces invariants', how: 'Reject or rewrite changes that would create cycles; clients roll back the rejected change and re-apply on the server state.', pros: ['Structure always valid'], cons: ['Optimistic client state can visibly jump'], when: 'Any tree or graph document.' },
    { name: 'Fractional indexing for order', how: 'Store child order as lexicographic keys so inserts never renumber siblings.', pros: ['Concurrent inserts commute'], cons: ['Keys grow; occasional rebalance'], when: 'Ordered children (layers, blocks).' },
    { name: 'Per-user undo as "set to previous only if unchanged"', how: 'Record (prop, old, new); undo only when current == new, else treat as conflict.', pros: ['Never clobbers others'], cons: ['Undo sometimes appears to do nothing'], when: 'Multi-user undo on LWW stores.' },
  ],
  takeaway: 'LWW is safe per property, not per structure. Put cross-object invariants in the server.',
})}
${c.scenario({
  title: 'The hot document: 5,000 people in one owner',
  severity: 'critical',
  context: 'A company all-hands doc is opened by 5,000 people during a live event. The architecture is a single owner per doc (Docs-style).',
  symptoms: ['Owner CPU pinned', 'Fan-out queue grows, acks slow for the 30 real editors', 'Presence traffic dominates'],
  rootCause: 'A single-writer design scales vertically per document. Fan-out and presence grow with viewers while edits stay constant.',
  impact: 'Editors lag or disconnect during the most visible moment.',
  solutions: [
    { name: 'Fan-out tier + viewer mode', how: 'Owner publishes committed ops once to a fan-out tier (pub/sub); viewers receive from it, presence is sampled.', pros: ['Owner cost ≈ editors'], cons: ['Extra hop of 10–50 ms for viewers'], when: 'Large audience, few editors (<a href="#/realtime-sync-presence">module 11</a>).' },
    { name: 'Sequencer-only service (Fluid-style)', how: 'The service only sequences and broadcasts; merging is client-side.', pros: ['Cheap per op'], cons: ['Clients carry merge logic'], when: 'You control the client libraries.' },
    { name: 'Snapshot read-only page', how: 'Serve a cached rendering to viewers beyond N, refreshing every few seconds.', pros: ['Almost free'], cons: ['Not live'], when: 'Broadcast-style docs.' },
  ],
  takeaway: 'Every architecture has a different bottleneck. Know which one you bought.',
})}

<h2>10. Hard follow-up questions</h2>
${c.details('Is Figma\'s multiplayer a CRDT?', '<p>Figma says it is <b>inspired by</b> CRDTs but is not one: a central server decides the order, so it can use last-writer-wins per property and skip tombstones. That is a design choice enabled by having a server, not a claim about general decentralised merging.</p>')}
${c.details('What does Fluid\'s service actually do?', '<p>It assigns a monotonically increasing sequence number to each submitted op and broadcasts it, plus stores a log and summaries. It does not interpret or transform ops. Clients rebase pending local ops over sequenced ops since their reference sequence.</p>')}
${c.details('Why can OT work with a server but is painful P2P?', '<p>Server OT only needs TP1 because the server serialises history. P2P OT needs TP2, which is notoriously hard to get right. CRDTs sidestep it by giving every element an identity (<a href="#/operational-transformation">module 9</a>, <a href="#/crdts">module 10</a>).</p>')}
${c.details('Could Docs move to CRDTs?', '<p>Technically yes; practically they would gain better offline and lose simple server-authoritative history, plus incur a migration of every doc. Without a decisive product requirement (days of offline), there is no business case. This is my inference, not a Google statement.</p>')}
${c.details('How do you design for the case where the algorithm must change later?', '<p>Version the op format and keep the op log the source of truth with a protocol version in every message. Dual-write to the new engine, replay old logs to build the new state, and cut over per document (<a href="#/database-at-every-stage">module 6</a>).</p>')}
${c.details('Which fact in this module are you least sure about?', '<p>Anything tagged <i>inferred</i>: Docs storage layout, per-doc owner mechanics, Paper internals, and Notion\'s online text merge. I would say so in an interview and ask whether the interviewer wants me to design to the requirements instead.</p>')}

<h2>11. Quiz</h2>
${c.quiz([
  { q: 'What is the main reason Figma can use last-writer-wins per property?', options: ['Properties never conflict', 'A central server arbitrates and the merge unit is a property, not a character', 'It uses a full CRDT with tombstones', 'Clients are always online'], answer: 1, explain: 'The server is the single authority, so LWW is deterministic; the merge unit is (object, property).' },
  { q: 'What does the Fluid service do with an op?', options: ['Transforms it against concurrent ops', 'Assigns a sequence number and broadcasts it', 'Rejects it unless it is a CRDT', 'Converts it to a snapshot'], answer: 1, explain: 'Total-order broadcast; clients merge.' },
  { q: 'Which statement about Google Docs internals is public?', options: ['Docs stores ops in Bigtable', 'Docs uses server-side OT', 'Each doc has a lease-holding owner process', 'Docs shards by workspace id'], answer: 1, explain: 'OT is described publicly; the storage/owner details are inference.' },
  { q: 'Why did Wave\'s federation complicate the system?', options: ['XMPP is slow', 'Each wavelet needed a host server to order ops and cross-server trust added failure modes', 'OT does not work with trees', 'Browsers cannot do HTTP'], answer: 1, explain: 'Ordering authority was spread across companies.' },
  { q: 'You need days of offline editing with no central server. Best fit?', options: ['Server-side OT', 'Figma-style LWW with server arbiter', 'Sequence CRDT with a relay', 'Fluid with strict sequencing'], answer: 2, explain: 'CRDTs merge in any order without an authority.' },
  { q: 'The main cost of a sequence CRDT in a long-lived doc is…', options: ['No convergence', 'Metadata and tombstone growth', 'Slow typing', 'No offline support'], answer: 1, explain: 'Ids and tombstones accumulate unless GC is possible.' },
  { q: 'Which is the best interview framing?', options: ['"OT is outdated"', '"Docs uses OT so I will too"', 'State merge unit, authority, offline needs, then pick', '"CRDT because it is mathematically elegant"'], answer: 2, explain: 'Requirements first.' },
])}
${c.takeaways([
  '<b>Unit of merge decides the design</b>: characters → OT/sequence CRDT; properties → LWW; blocks → transactions.',
  '<b>Docs and Wave</b>: central OT, one authority per doc; Wave\'s federation was the part that did not survive.',
  '<b>Figma</b>: server-authoritative LWW per property, fractional indexing, invariants enforced centrally.',
  '<b>Fluid</b>: dumb sequencing service, smart clients; <b>Yjs</b>: no authority, metadata cost, offline free.',
  '<b>Be honest about sources</b>: say what is public and what you are inferring.',
  'Next: put it together under pressure in <a href="#/deep-dive-interviews">Deep-dive interviews</a> and <a href="#/mock-interview-simulator">the mock simulator</a>.',
])}
`;

      /* ---------------- Lab 1: matcher ---------------- */
      const W = {};
      DIMS.forEach((d) => (W[d.id] = 1));
      let selSys = 'docs';
      const q = (id) => root.querySelector(id);
      function scoreOf(sys) {
        let tot = 0, max = 0;
        DIMS.forEach((d) => { tot += W[d.id] * sys.s[d.id]; max += W[d.id] * 5; });
        return max ? tot / max : 0;
      }
      function renderMatch() {
        DIMS.forEach((d) => { q('#rw-w-' + d.id).value = W[d.id]; q('#rw-wv-' + d.id).textContent = ['0 ignore', '1 nice', '2 key', '3 must'][W[d.id]]; });
        const ranked = SYS.map((s) => ({ s, v: scoreOf(s) })).sort((a, b) => b.v - a.v);
        q('#rw-bars').innerHTML = ranked.map((r) => `<div class="rw-bar ${r.s.id === selSys ? 'sel' : ''}" data-sys="${r.s.id}">
          <span style="color:${r.s.color}"><b>${r.s.name}</b></span>
          <div class="rw-track"><div class="rw-fill" style="width:${Math.round(r.v * 100)}%;background:${r.s.color}"></div></div>
          <span class="mono">${Math.round(r.v * 100)}%</span></div>`).join('');
        q('#rw-bars').querySelectorAll('.rw-bar').forEach((el) => el.addEventListener('click', () => { selSys = el.dataset.sys; renderMatch(); }));
        const s = S(selSys);
        q('#rw-card').innerHTML = `<h4 style="color:${s.color}">${s.name} <span class="small muted">· ${s.fam}</span></h4>
          <p>${s.why}</p>
          <div class="rw-box"><div><b class="rw-keep">Public</b><ul>${s.pub.map((x) => `<li>${x}</li>`).join('')}</ul></div>
          <div><b class="rw-lose">Inferred / unknown</b><ul>${s.inf.map((x) => `<li>${x}</li>`).join('')}</ul></div></div>
          <div class="small muted">Strongest dimensions: ${DIMS.filter((d) => s.s[d.id] >= 4).map((d) => d.name).join('; ') || 'none'}. Weakest: ${DIMS.filter((d) => s.s[d.id] <= 1).map((d) => d.name).join('; ') || 'none'}.</div>`;
        const top = ranked[0], second = ranked[1];
        const gap = Math.round((top.v - second.v) * 100);
        q('#rw-verdict').innerHTML = `Best fit: <b style="color:${top.s.color}">${top.s.name}</b> (${top.s.fam}). ` + (gap < 5 ? `Only ${gap} points ahead of ${second.s.name}: the requirements do not decide it, ask another clarifying question.` : `${gap} points ahead of ${second.s.name}.`);
      }
      DIMS.forEach((d) => q('#rw-w-' + d.id).addEventListener('input', (e) => { W[d.id] = +e.target.value; renderMatch(); }));
      Object.keys(PRESETS).forEach((k) => q('#rw-p-' + k).addEventListener('click', () => { Object.assign(W, PRESETS[k].w); renderMatch(); }));
      q('#rw-p-reset').addEventListener('click', () => { DIMS.forEach((d) => (W[d.id] = 1)); renderMatch(); });
      renderMatch();

      /* ---------------- Lab 2: conflict playground ---------------- */
      const base = 'Hello world';
      function otInsertBoth(first) {
        // both insert at index 5: Alice " dear", Bob "!"; server order decides transform
        const ops = { a: { pos: 5, s: ' dear' }, b: { pos: 5, s: '!' } };
        const f = first, s = first === 'a' ? 'b' : 'a';
        let t = base.slice(0, ops[f].pos) + ops[f].s + base.slice(ops[f].pos);
        const p2 = ops[s].pos + ops[f].s.length; // tie at same position: later op shifts right
        t = t.slice(0, p2) + ops[s].s + t.slice(p2);
        return t;
      }
      function crdtInsertBoth() {
        // RGA-style: same origin, higher client id first (deterministic regardless of arrival order)
        return base.slice(0, 5) + '!' + ' dear' + base.slice(5);
      }
      function lwwText(first) {
        return first === 'a' ? base.slice(0, 5) + '!' + base.slice(5) : base.slice(0, 5) + ' dear' + base.slice(5);
      }
      const SCEN = {
        ins: (f) => [
          { t: 'OT (central server)', r: otInsertBoth(f), n: 'Both kept. The second op is transformed past the first, so order follows server arrival: change "Server sees first" and the text changes.', k: 1 },
          { t: 'LWW (whole value)', r: lwwText(f), n: 'One insertion is lost: LWW treats the text as one value, which is why Figma does not use it for characters.', k: 0 },
          { t: 'Sequence CRDT', r: crdtInsertBoth(), n: 'Both kept and the result is independent of arrival order: ties are broken by element id.', k: 1 },
        ],
        prop: (f) => [
          { t: 'OT (json ops)', r: 'fill = ' + (f === 'a' ? 'blue' : 'red'), n: 'Second op arrives last and overwrites. Same as LWW for a scalar.', k: 1 },
          { t: 'LWW per property', r: 'fill = ' + (f === 'a' ? 'blue' : 'red'), n: 'Last arrival at the server wins. Simple, deterministic, loser is not told.', k: 1 },
          { t: 'CRDT map (LWW register)', r: 'fill = blue', n: 'Higher (timestamp, client id) wins regardless of arrival order. Clock skew can pick the "older" edit.', k: 1 },
        ],
        delins: (f) => [
          { t: 'OT (central server)', r: 'Hello x', n: 'Whichever op is second is transformed: the insert lands at the deletion point, or the delete is split around it. Dropping the insert instead is a product policy choice.', k: 1 },
          { t: 'LWW (whole value)', r: f === 'a' ? 'Hello wxorld' : 'Hello ', n: 'Whole-value overwrite: whoever arrives last erases the other, including unrelated text.', k: 0 },
          { t: 'Sequence CRDT', r: 'Hello x', n: 'Delete only tombstones the characters Alice saw. Bob\'s new character has its own id and survives.', k: 1 },
        ],
        move: (f) => [
          { t: 'Naive LWW on parent', r: 'A.parent = B and B.parent = A → cycle!', n: 'Each write is valid alone; together they break the tree.', k: 0 },
          { t: 'Server-authoritative (Figma-style)', r: f === 'a' ? 'A inside B; Bob\'s move rejected' : 'B inside A; Alice\'s move rejected', n: 'The server applies the first and rejects the second because it would create a cycle. Public design.', k: 1 },
          { t: 'Tree CRDT (move op)', r: 'one move is undone deterministically', n: 'Kleppmann et al. move operation: undo-redo by timestamp so all replicas agree on a cycle-free tree.', k: 1 },
        ],
      };
      function runConflict() {
        const sc = q('#rw-cf-sc').value, f = q('#rw-cf-first').value;
        const out = SCEN[sc](f);
        q('#rw-cf-out').innerHTML = out.map((o) => `<div class="rw-lane"><h4>${o.t}</h4><div class="rw-res ${o.k ? 'rw-keep' : 'rw-lose'}">${c.esc(o.r)}</div><div class="rw-note">${o.n}</div></div>`).join('');
        q('#rw-cf-note').innerHTML = 'Green = no intent lost, red = something was lost or corrupted. Initial text: <span class="mono">' + base + '</span>';
      }
      q('#rw-cf-run').addEventListener('click', runConflict);
      q('#rw-cf-sc').addEventListener('change', runConflict);
      q('#rw-cf-first').addEventListener('change', runConflict);
      runConflict();

      /* ---------------- Lab 3: timeline ---------------- */
      let tlIdx = 3;
      function visibleEvents() {
        const tr = q('#rw-tl-tr').value, inf = q('#rw-tl-inf').checked;
        return TL.map((e, i) => ({ e, i })).filter((x) => (tr === 'all' || x.e.tr === tr) && (inf || x.e.conf !== 'I'));
      }
      function renderTL() {
        const vis = visibleEvents();
        if (!vis.some((x) => x.i === tlIdx) && vis.length) tlIdx = vis[0].i;
        q('#rw-tl-y').value = tlIdx;
        const min = 2005, max = 2023.5;
        const xp = (y) => ((y - min) / (max - min)) * 94 + 3;
        q('#rw-tl').innerHTML = '<div class="rw-tl-line"></div>' + vis.map((x) => `<div class="rw-dot ${x.i === tlIdx ? 'sel' : ''}" data-i="${x.i}" style="left:${xp(x.e.y)}%;border-color:${CONF[x.e.conf][1]}" title="${c.esc(x.e.t)}">${TRL[x.e.tr]}</div><div class="rw-yr" style="left:${xp(x.e.y)}%">${x.e.y % 1 ? '' : Math.floor(x.e.y)}</div>`).join('');
        q('#rw-tl').querySelectorAll('.rw-dot').forEach((el) => el.addEventListener('click', () => { tlIdx = +el.dataset.i; renderTL(); }));
        const e = TL[tlIdx];
        q('#rw-tl-yv').textContent = Math.floor(e.y);
        q('#rw-tl-card').innerHTML = `<h4>${Math.floor(e.y)} · ${e.t} <span class="rw-conf" style="color:${CONF[e.conf][1]};border-color:${CONF[e.conf][1]}">${CONF[e.conf][0]}</span> <span class="small muted">track: ${e.tr}</span></h4><p>${e.d}</p>
          <div class="small muted">D = product · T = protocol · I = infrastructure (letters in the dots). Dots: green public, amber widely reported, red inferred.</div>`;
      }
      q('#rw-tl-y').addEventListener('input', (e) => { tlIdx = +e.target.value; renderTL(); });
      q('#rw-tl-tr').addEventListener('change', renderTL);
      q('#rw-tl-inf').addEventListener('change', renderTL);
      renderTL();
    },
  });
})();
