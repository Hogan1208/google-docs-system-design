#!/usr/bin/env node
'use strict';
/*
 * mini-Docs: a runnable Stage-1/Stage-2 Google-Docs backend in one Node process, zero npm dependencies.
 *
 *   node server/index.js                     # http://localhost:7171  (also serves the whole course)
 *   node server/index.js --reset             # wipe server/data/docs.db and re-seed (3 users, 2 docs)
 *   node server/index.js --nodes 5 --snap-every 50 --lease-ttl 5000 --port 7272
 */
const path = require('node:path');
const { Store } = require('./lib/db');
const { Cluster } = require('./cluster');
const { BotManager } = require('./bots');
const { buildApi } = require('./api');
const { createServer } = require('./lib/http');
const { attachWebSocket } = require('./lib/ws');

function startServer(opts = {}) {
  const store = new Store(opts.dbFile || path.join(__dirname, 'data', 'docs.db'), { reset: !!opts.reset });
  const cluster = new Cluster(store, {
    nodes: opts.nodes || 3,
    ttlMs: opts.leaseTtlMs || 5000,
    renewMs: opts.renewMs || 1500,
    snapEvery: opts.snapEvery || 100,
    idleSnapMs: opts.idleSnapMs || 10000,
    checkMs: opts.checkMs || 3000,
  }).start();
  const bots = new BotManager(cluster);
  const router = buildApi({ cluster, store, bots });
  const server = createServer({ router, staticRoot: path.resolve(__dirname, '..') });

  let wsCount = 0;
  attachWebSocket(server, '/ws', (ws) => {
    wsCount++;
    const session = cluster.connect({
      kind: 'ws',
      send: (m) => ws.send(JSON.stringify(m)),
      close: (code, reason) => ws.close(code, reason),
    });
    ws.on('message', (text) => {
      let msg;
      try {
        msg = JSON.parse(text);
      } catch (e) {
        return session.send({ t: 'error', code: 'bad_json' });
      }
      cluster.receive(session, msg);
    });
    ws.on('close', () => {
      wsCount--;
      cluster.disconnect(session);
    });
  });

  const port = opts.port === undefined ? 7171 : opts.port;
  const ready = new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, opts.host, () => resolve(server.address().port));
  });

  async function close() {
    bots.stop();
    router.closeStreams();
    cluster.stop();
    server.closeAllConnections && server.closeAllConnections();
    await new Promise((r) => server.close(() => r()));
    store.close();
  }

  return { store, cluster, bots, server, router, ready, close, wsCount: () => wsCount };
}

module.exports = { startServer };

if (require.main === module) {
  const args = parseArgs(process.argv.slice(2));
  const num = (v, d) => (v !== undefined && v !== true && isFinite(Number(v)) ? Number(v) : d);
  const app = startServer({
    port: num(process.env.PORT || args.port, 7171),
    reset: !!args.reset,
    nodes: num(args.nodes, 3),
    snapEvery: num(args['snap-every'], 100),
    leaseTtlMs: num(args['lease-ttl'], 5000),
    renewMs: num(args['renew-ms'], 1500),
  });
  app.ready.then(
    (port) => {
      const base = `http://localhost:${port}`;
      console.log(`\n  📝  mini-Docs listening on ${base}${args.reset ? '   (database reset + seeded)' : ''}`);
      console.log(`      Course:     ${base}/#/live-system-lab`);
      console.log(`      Editor:     ${base}/server/editor.html?doc=doc-welcome&user=alice   (open it in 2 tabs)`);
      console.log(`      Dashboard:  ${base}/server/dashboard.html`);
      console.log(`      WebSocket:  ws://localhost:${port}/ws     SQLite: server/data/docs.db (WAL)`);
      console.log(`      Collab:     ${app.cluster.nodes.size} nodes, lease TTL ${app.cluster.opts.ttlMs} ms, snapshot every ${app.cluster.opts.snapEvery} ops\n`);
    },
    (e) => {
      if (e.code === 'EADDRINUSE') console.error(`Port in use — try: PORT=7272 node server/index.js`);
      else console.error(e);
      process.exit(1);
    }
  );
  let closing = false;
  const shutdown = (sig) => {
    if (closing) return;
    closing = true;
    console.log(`\n${sig} — shutting down`);
    app.close().then(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const [k, v] = a.slice(2).split('=');
    if (v !== undefined) out[k] = v;
    else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) out[k] = argv[++i];
    else out[k] = true;
  }
  return out;
}
