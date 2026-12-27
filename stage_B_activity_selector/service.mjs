// Minimal RFC 6455 text-frame broadcaster; no compression, TLS or extensions.
import http from 'node:http';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { createBoard, VersionedSnapshotCache, digest } from './protocol.mjs';
import { chooseTransport, payloadRegretBound } from './adaptive_policy.mjs';

const config = JSON.parse(process.argv[2]);
const db = new DatabaseSync(config.databasePath);
db.exec('PRAGMA journal_mode=WAL; CREATE TABLE board (id INTEGER PRIMARY KEY, payload TEXT NOT NULL)');
let state = createBoard(config.sizeKiB, config.seed, config.deltaFraction);
db.prepare('INSERT INTO board VALUES (1,?)').run(JSON.stringify(state));
const select = db.prepare('SELECT payload FROM board WHERE id=1');
const update = db.prepare('UPDATE board SET payload=? WHERE id=1');
const cache = new VersionedSnapshotCache(true);
const peers = new Set();
let stats;
const reset = () => { stats = { originReads: 0, writes: 0, cacheHits: 0, coalesced: 0, cacheMissLoads: 0, wsPayloadBytes: 0, wsFrameBytes: 0, httpResponseBodyBytes: 0, pullRequests: 0 }; };
reset();
function frame(text) {
  const b = Buffer.from(text); let h;
  if (b.length < 126) { h = Buffer.from([0x81, b.length]); }
  else if (b.length <= 65535) { h = Buffer.alloc(4); h[0] = 0x81; h[1] = 126; h.writeUInt16BE(b.length, 2); }
  else { h = Buffer.alloc(10); h[0] = 0x81; h[1] = 127; h.writeBigUInt64BE(BigInt(b.length), 2); }
  return Buffer.concat([h, b]);
}
function broadcast(message) {
  const text = JSON.stringify(message), b = frame(text);
  for (const peer of peers) { peer.write(b); stats.wsPayloadBytes += Buffer.byteLength(text); stats.wsFrameBytes += b.length; }
}
async function readOrigin() {
  stats.originReads++;
  if (config.originDelayMs) await delay(config.originDelayMs);
  return JSON.parse(select.get().payload);
}
function json(res, value, counted = false) {
  const body = JSON.stringify(value);
  if (counted) stats.httpResponseBodyBytes += Buffer.byteLength(body);
  res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store' });
  res.end(body);
}
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/bootstrap') return json(res, state);
    if (url.pathname === '/metrics') return json(res, { ...stats, version: state.version, hash: digest(state), peers: peers.size });
    if (url.pathname === '/state') {
      stats.pullRequests++;
      const target = Number(url.searchParams.get('version'));
      const pulled = config.mode !== 'PULL_VERSIONED'
        ? await cache.get(target, readOrigin, stats) : await readOrigin();
      return json(res, pulled, true);
    }
    if (url.pathname === '/mutate' && req.method === 'POST') {
      let body = ''; for await (const part of req) body += part;
      const change = JSON.parse(body);
      reset();
      state = { ...state, version: state.version + 1, blob: String.fromCharCode(65 + change.round % 26).repeat(state.blob.length) };
      db.exec('BEGIN IMMEDIATE');
      try { update.run(JSON.stringify(state)); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
      const committedNs = process.hrtime.bigint().toString(); stats.writes++;
      cache.invalidate();
      const common = { v: state.version, committedNs };
      const deltaMessage = { type: 'blob', ...common, blob: state.blob };
      const hintMessage = { type: 'changed', ...common };
      const snapshotBytes = Buffer.byteLength(JSON.stringify(state));
      const deltaBytes = Buffer.byteLength(JSON.stringify(deltaMessage));
      const hintBytes = Buffer.byteLength(JSON.stringify(hintMessage));
      const actualActive = Math.round(config.n * config.activeFraction);
      const estimatedActive = config.mode === 'ADAPTIVE_NOISY'
        ? Math.max(0, Math.min(config.n, actualActive + (change.round % 2 ? 20 : -20))) : actualActive;
      const decision = chooseTransport({ n: config.n, estimatedActive, snapshotBytes, deltaBytes, hintBytes });
      const actualDeltaCost = config.n * deltaBytes;
      const actualPullCost = config.n * hintBytes + actualActive * snapshotBytes;
      const choice = config.mode === 'DELTA_PUSH' ? 'delta' : config.mode === 'PULL_SINGLEFLIGHT' ? 'pull' : decision.choice;
      broadcast(choice === 'delta' ? deltaMessage : hintMessage);
      return json(res, { version: state.version, hash: digest(state), stateBytes: snapshotBytes, committedNs,
        choice, estimatedActive, actualActive, deltaBytes, hintBytes, actualDeltaCost, actualPullCost,
        oracleBytes: Math.min(actualDeltaCost, actualPullCost),
        regretBoundBytes: payloadRegretBound(snapshotBytes, estimatedActive, actualActive) });
    }
    res.writeHead(404); res.end();
  } catch (e) { res.writeHead(500); res.end(JSON.stringify({ error: String(e) })); }
});
server.on('upgrade', (req, socket) => {
  const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  peers.add(socket); socket.setNoDelay(true);
  socket.on('data', chunk => { if ((chunk[0] & 0x0f) === 8) { socket.end(Buffer.from([0x88, 0])); } });
  socket.on('error', () => peers.delete(socket)); socket.on('close', () => peers.delete(socket));
});
server.listen(0, '127.0.0.1', () => process.send({ port: server.address().port, sqliteVersion: db.prepare('select sqlite_version() as version').get().version }));
process.on('message', msg => { if (msg === 'shutdown') { for (const p of peers) p.destroy(); server.close(() => { db.close(); process.exit(0); }); } });
