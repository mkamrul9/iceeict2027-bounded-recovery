import test from 'node:test';
import assert from 'node:assert/strict';
import { createBoard, digest, installSnapshot, installPatch, VersionedSnapshotCache } from './protocol.mjs';
import { setTimeout as delay } from 'node:timers/promises';

test('exact payload calibration and deterministic serialization', () => {
  for (const size of [10, 50, 250]) { const state = createBoard(size, 1001); assert.equal(Buffer.byteLength(JSON.stringify(state)), size * 1024); assert.equal(digest(state), digest(createBoard(size, 1001))); }
});
test('all six response permutations preserve monotonic installed versions', () => {
  for (const ordering of [[2,3,4],[2,4,3],[3,2,4],[3,4,2],[4,2,3],[4,3,2]]) {
    const client = { state: createBoard(10, 1) }; let prior = 1;
    for (const v of ordering) { installSnapshot(client, { ...createBoard(10, 1), version: v }); assert.ok(client.state.version >= prior); prior = client.state.version; }
    assert.equal(client.state.version, 4);
  }
});
test('notification target barrier rejects origin and cache states behind requested version', () => {
  const client = { state: createBoard(10, 1) };
  assert.equal(installSnapshot(client, { ...client.state, version: 2 }, 3), false); assert.equal(client.state.version, 1);
});
test('duplicate deltas are idempotent and version gaps trigger snapshot recovery', () => {
  const client = { state: createBoard(10, 1) }, patch = { v: 2, index: 0, title: 'changed' };
  assert.equal(installPatch(client, patch), 'installed'); const hash = digest(client.state);
  assert.equal(installPatch(client, patch), 'ignored'); assert.equal(digest(client.state), hash);
  assert.equal(installPatch(client, { ...patch, v: 4 }), 'gap');
  assert.equal(installSnapshot(client, { ...client.state, version: 4 }, 4), true);
});
test('100 concurrent cold misses issue one loader call with singleflight and 100 without', async () => {
  for (const coalesce of [true, false]) {
    const cache = new VersionedSnapshotCache(coalesce), stats = { cacheHits: 0, coalesced: 0, cacheMissLoads: 0 }; let calls = 0;
    const load = async () => { calls++; await delay(5); return { version: 2 }; };
    const result = await Promise.all(Array.from({ length: 100 }, () => cache.get(2, load, stats)));
    assert.ok(result.every(x => x.version === 2)); assert.equal(calls, coalesce ? 1 : 100); assert.equal(stats.coalesced, coalesce ? 99 : 0);
  }
});
test('cache refuses late older overwrites while serving each waiting request correctly', async () => {
  const cache = new VersionedSnapshotCache(true), stats = { cacheHits: 0, coalesced: 0, cacheMissLoads: 0 };
  const old = cache.get(2, async () => { await delay(20); return { version: 2 }; }, stats);
  await cache.get(3, async () => ({ version: 3 }), stats); await old; assert.equal(cache.value.version, 3);
});
test('failed singleflight loader is evicted so a retry can succeed', async () => {
  const cache = new VersionedSnapshotCache(true), stats = { cacheHits: 0, coalesced: 0, cacheMissLoads: 0 };
  await assert.rejects(cache.get(2, async () => { throw new Error('outage'); }, stats)); assert.equal(cache.pending.size, 0);
  assert.equal((await cache.get(2, async () => ({ version: 2 }), stats)).version, 2);
});
test('origin below requested version cannot populate cache', async () => {
  const cache = new VersionedSnapshotCache(true), stats = { cacheHits: 0, coalesced: 0, cacheMissLoads: 0 };
  await assert.rejects(cache.get(3, async () => ({ version: 2 }), stats), /ORIGIN_BEHIND_TARGET/); assert.equal(cache.value, null);
});
