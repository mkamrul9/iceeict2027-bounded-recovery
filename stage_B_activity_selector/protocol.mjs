import { createHash } from 'node:crypto';

export function digest(state) {
  return createHash('sha256').update(JSON.stringify(state)).digest('hex');
}

export function installSnapshot(client, snapshot, targetVersion = 0) {
  if (!Number.isSafeInteger(snapshot.version) || snapshot.version < targetVersion || snapshot.version < client.state.version) return false;
  client.state = snapshot;
  return true;
}

export function installPatch(client, patch) {
  if (patch.v <= client.state.version) return 'ignored';
  if (patch.v !== client.state.version + 1) return 'gap';
  client.state.tasks[patch.index].title = patch.title;
  client.state.version = patch.v;
  return 'installed';
}

export class VersionedSnapshotCache {
  constructor(coalesce) { this.coalesce = coalesce; this.value = null; this.pending = new Map(); }
  invalidate() { this.value = null; }
  async get(version, load, stats) {
    if (this.value && this.value.version >= version) { stats.cacheHits++; return this.value; }
    if (this.coalesce && this.pending.has(version)) { stats.coalesced++; return this.pending.get(version); }
    stats.cacheMissLoads++;
    const promise = (async () => {
      const state = await load();
      if (state.version < version) throw new Error('ORIGIN_BEHIND_TARGET');
      if (!this.value || state.version >= this.value.version) this.value = state;
      return state;
    })();
    if (this.coalesce) this.pending.set(version, promise);
    try { return await promise; }
    finally { if (this.pending.get(version) === promise) this.pending.delete(version); }
  }
}

export function createBoard(sizeKiB, seed, deltaFraction = .01) {
  const board = { version: 1, columns: ['todo', 'doing', 'done'], tasks: Array.from({ length: 12 }, (_, i) => ({ id: `task-${i}`, title: `task-${String(seed).padStart(5, '0')}-${String(i).padStart(5, '0')}`, column: i % 3 })), padding: '' };
  board.blob = 'b'.repeat(Math.floor(sizeKiB * 1024 * deltaFraction));
  board.padding = 'x'.repeat(Math.max(0, sizeKiB * 1024 - Buffer.byteLength(JSON.stringify(board))));
  if (Buffer.byteLength(JSON.stringify(board)) !== sizeKiB * 1024) throw new Error('State calibration mismatch');
  return board;
}

export function installBlob(client, patch) {
  if (patch.v <= client.state.version) return 'ignored';
  if (patch.v !== client.state.version + 1) return 'gap';
  client.state.blob = patch.blob; client.state.version = patch.v;
  return 'installed';
}
