// The storage history ("pool.used", "pool.size") follows one pool. Which one
// is kept in the server's kv as "truenas:<pool name>" or "path:<mount>", so
// the history never joins two pools: while the pool it follows is still
// there, it stays with it, even after a bigger pool is added; when that pool
// is gone, the history starts over on the next one.

import type { Pool } from './types.ts';

const largest = (pools: Pool[]): Pool | undefined => pools.slice().sort((a, b) => b.sizeBytes - a.sizeBytes)[0];

/** The TrueNAS pool the history follows: the one named, while it exists, else the largest. */
export function recordedPool(pools: Pool[] | undefined, following: string | null | undefined): Pool | undefined {
  if (!pools?.length) return undefined;
  const name = following?.startsWith('truenas:') ? following.slice('truenas:'.length) : undefined;
  return (name !== undefined && pools.find((p) => p.name === name)) || largest(pools);
}

export interface PoolSample {
  /** What the history follows from now on. */
  id: string;
  used: number;
  size: number;
  /** The history so far belongs to another pool, so it goes before this sample. */
  restart: boolean;
}

/**
 * What to record for the storage history, or null to record nothing this
 * time. `truenasSetUp`: with TrueNAS set up, a poll that brings no pool (it
 * didn't answer, or its pool query failed) records nothing; that is no
 * reason to start the history over on /pool.
 */
export function poolSample(
  pools: Pool[] | undefined,
  mount: { path: string; usedBytes: number; totalBytes: number } | null | undefined,
  following: string | undefined,
  truenasSetUp: boolean,
): PoolSample | null {
  const pool = recordedPool(pools, following);
  let id: string;
  let used: number;
  let size: number;
  if (pool) [id, used, size] = [`truenas:${pool.name}`, pool.usedBytes, pool.sizeBytes];
  else if (truenasSetUp) return null;
  else if (mount) [id, used, size] = [`path:${mount.path}`, mount.usedBytes, mount.totalBytes];
  else return null;
  return { id, used, size, restart: following !== undefined && following !== id };
}
