// Each container's updates and rollbacks, kept past a restart: when, from
// which image to which, how long it took and how it ended. The last 20 per
// container, for the container page.

import type { UpdateRecord } from '../shared/types.ts';
import { kvGet, kvSet } from './db.ts';

const KEY = 'update-history';
const PER_CONTAINER = 20;
const CONTAINERS = 300;

/** Remember one finished update or rollback, newest first. */
export function recordUpdate(container: string, r: UpdateRecord): void {
  const all = kvGet<Record<string, UpdateRecord[]>>(KEY) ?? {};
  all[container] = [r, ...(all[container] ?? [])].slice(0, PER_CONTAINER);
  // Containers come and go: past the cap, the ones with the oldest last update are forgotten.
  const names = Object.keys(all);
  if (names.length > CONTAINERS) {
    names.sort((a, b) => (all[b][0]?.at ?? 0) - (all[a][0]?.at ?? 0));
    for (const n of names.slice(CONTAINERS)) delete all[n];
  }
  kvSet(KEY, all);
}

/** A container's updates and rollbacks, newest first. */
export function updateHistory(container: string): UpdateRecord[] {
  return (kvGet<Record<string, UpdateRecord[]>>(KEY) ?? {})[container] ?? [];
}
