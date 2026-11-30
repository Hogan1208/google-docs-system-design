# 📝 Google Docs System Design Academy — Staff Level

An interactive, offline platform for learning how to design a **real-time collaborative editor (Google Docs)** at
staff-engineer depth, going from **one user pressing "Save" on one server** to **a billion users and millions of people
typing into shared documents at once, across regions**.

- **Every stage, end to end (S0 → S5):** what breaks, the fix, the numbers, the architecture diagram you draw on the
  whiteboard, and **what the database looks like at that stage**. That means tables, keys, shards, sample rows and the exact queries,
  from one Postgres table to sharded SQL + Bigtable op log + object storage + Zanzibar ACLs + Spanner.
- **Core deep dives** with live simulators: Operational Transformation (Jupiter client/server, transform playground,
  convergence fuzzer), CRDTs (RGA/YATA, tombstones), stateful collab servers (consistent hashing, owner leases, epochs &
  fencing), op log + snapshots + compaction, presence & hot docs, offline sync, version history & multi-user undo,
  sharing/ACLs (Zanzibar), comments & suggestions, search, rich text & huge docs, multi-region & failover, reliability.
- **Interview format throughout:** interviewer ↔ staff-candidate conversations with pushback, weak-vs-strong answers,
  failure scenarios (problem → solution), 70+ hard questions, full mock transcripts and a timed mock-interview simulator.
- 🎬 **Narrated explainers for every page.** If you'd rather not read, press **▶ Watch the explainer**. A video-like player talks you
  through the page step by step, **spotlights the exact part it is explaining**, shows an animated visual, and drives the
  labs for you, pausing at "Your turn" moments.
- 🧪 **A runnable mini-Docs server** (`server/`) with real WebSockets, central-server OT, a SQLite op log + snapshots (the stage-1/2 schema), 3 simulated collab nodes with
  consistent hashing, owner leases and fencing epochs, bots, chaos (kill/pause a node, drop acks), a live dashboard
  and a read-only SQL console.

## Start the platform

No build step and no npm install (Node ≥ 22). Pick one:

```bash
cd google-docs-system-design

# Option 1: the practical server (serves the course + collaborative editor + dashboard)
node server/index.js                 # → http://localhost:7171
                                     #   editor:    http://localhost:7171/server/editor.html
                                     #   dashboard: http://localhost:7171/server/dashboard.html
node server/index.js --reset         # start with a fresh database

# Option 2: static only (labs that need the server use an in-browser fallback)
python3 -m http.server 8788          # → http://localhost:8788
```

Stop with `Ctrl + C`. See [`server/README.md`](server/README.md) for guided experiments, bots, chaos and the load generator.

## Watching the explainers

| Action | How |
|---|---|
| Start | **▶ Watch the explainer** at the top of a page, the floating **🎬 Explain this page** button, or add `?tour` to the URL (e.g. `#/database-at-every-stage?tour`) |
| Watch the whole course | Home page → **🎬 Watch the explainers instead**: each page's explainer plays, then continues to the next page |
| Controls | `Space` play/pause · `←` / `→` previous/next step · `Esc` close · ☰ chapters · speed 0.8–1.7× · 🔊 voice on/off (captions only) |

## Curriculum

| Section | Modules |
|---|---|
| 🎯 Interview framing | Requirements & estimation · APIs, protocol & data model · High-level architecture (life of a keystroke) · **Whiteboard HLD for every stage, each with its database view** |
| 📈 Scaling journey 1 → 1B | The scaling journey S0 → S5 · **Database at every stage** · Collab server scaling (ownership, leases, fencing) · Storage: op log, snapshots, compaction |
| ✍️ Core deep dives | Operational Transformation · CRDTs · Real-time sync & presence · Offline editing · Version history & undo |
| 🔐 Sharing, comments, search & rich docs | Permissions & sharing (Zanzibar) · Comments, suggestions & notifications · Search & indexing · Rich text & large docs |
| 🌍 Reliability & global | Multi-region & consistency · Reliability & observability · Real-world architectures (Docs, Wave, Figma, Notion, Fluid, Yjs) |
| 🧪 Practical lab | Run the mini-Docs server and break it |
| 🧠 Staff-level interview | Mock transcripts & deep dives · 70+ hard questions · Timed mock interview simulator |

## Project layout

```
index.html               app shell
assets/                  core runtime (router, components, sim helpers), theme, explainer player (tour.js/.css)
modules/NN-*.js          one file per topic
tours/NN-*.js            narrated explainer script for each module
server/                  runnable mini-Docs backend (WebSocket + OT + SQLite), editor, dashboard, load generator
DESIGN.md                canonical stages, numbers and database schemas used by every page
tools/validate.js        jsdom smoke test (cd tools && npm i && node validate.js)
tools/validate-tours.js  checks every explainer step targets something real on its page
AUTHORING.md / TOURS.md  how to write/extend a module / an explainer
```
