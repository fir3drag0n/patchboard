// Image updates, as reported by Diun's webhook notifier. Diun checks registries
// on its own schedule and POSTs one notice per image with a new digest. Each
// notice is matched to the containers running that image and remembered with
// the image id they ran at the time; once a container runs a different image
// id, the update was applied and the flag clears by itself.

import type { Container, ImageUpdate } from '../shared/types.ts';
import { kvGet, kvSet } from './db.ts';

interface Stored extends ImageUpdate {
  /** Image id the container had when the notice arrived. */
  imageIdAtNotice?: string;
  /** When the container was last missing from Docker's list, while it stays missing. */
  goneSince?: number;
  /** Who found it: Diun's notice, or Patchboard's own look at the registry. */
  source?: 'diun' | 'registry';
}

// A container is missing for a few seconds while compose recreates it, and
// all of a host's containers are missing while that host doesn't answer. Diun
// sends a notice once, so the mark waits this long before it goes with them.
const GONE_GRACE = 24 * 60 * 60_000;

const KEY = 'image-updates';

/** "docker.io/library/postgres:16" and "postgres:16" are the same image. */
export function normalizeImage(ref: string): string {
  let r = ref.trim().toLowerCase().replace(/@sha256:[a-f0-9]+$/, '');
  r = r.replace(/^(docker\.io|index\.docker\.io|registry-1\.docker\.io)\//, '').replace(/^library\//, '');
  if (!/:[^/]+$/.test(r)) r += ':latest';
  return r;
}

export interface DiunNotice {
  status?: string;
  image?: string;
  hub_link?: string;
  created?: string;
  metadata?: Record<string, string>;
}

/** Record a Diun notice against matching containers. Returns the names flagged. */
export function recordDiunNotice(n: DiunNotice, containers: Container[]): string[] {
  if (!n.image || (n.status && !['new', 'update'].includes(n.status))) return [];
  const want = normalizeImage(n.image);
  const named = (n.metadata?.ctn_names ?? '').split(/[,\s]+/).filter(Boolean);
  const matches = containers.filter((c) => named.includes(c.name) || normalizeImage(c.image) === want);
  // A "new" notice for an image Diun has just started watching isn't news.
  if (n.status === 'new') return [];
  const all = kvGet<Record<string, Stored>>(KEY) ?? {};
  for (const c of matches) {
    all[c.name] = { image: c.image, at: Date.now(), link: n.hub_link || undefined, imageIdAtNotice: c.imageId, source: 'diun' };
  }
  kvSet(KEY, all);
  return matches.map((c) => c.name);
}

/**
 * Drop flags whose container now runs a different image, or has been gone a
 * day. Returns true if what pendingUpdates shows changed.
 */
export function settleUpdates(containers: Container[], now = Date.now()): boolean {
  const all = kvGet<Record<string, Stored>>(KEY) ?? {};
  const byName = new Map(containers.map((c) => [c.name, c]));
  let changed = false;
  let saved = false;
  for (const [name, u] of Object.entries(all)) {
    const c = byName.get(name);
    if (!c) {
      if (!u.goneSince) {
        u.goneSince = now;
        saved = true;
      } else if (now - u.goneSince > GONE_GRACE) {
        delete all[name];
        changed = true;
      }
    } else if (u.imageIdAtNotice && c.imageId && c.imageId !== u.imageIdAtNotice) {
      delete all[name];
      changed = true;
    } else if (u.goneSince) {
      delete u.goneSince;
      saved = true;
    }
  }
  if (changed || saved) kvSet(KEY, all);
  return changed;
}

export function pendingUpdates(): Record<string, ImageUpdate> {
  const all = kvGet<Record<string, Stored>>(KEY) ?? {};
  const held = heldContainers();
  // A container held at its version never shows an update: not on Home, in Stacks, an alert or the summary.
  return Object.fromEntries(Object.entries(all).filter(([k]) => !held.has(k)).map(([k, { imageIdAtNotice: _drop, goneSince: _gone, source: _source, ...u }]) => [k, u]));
}

const HOLDS = 'update-holds';

/** Containers kept at the version they run: their updates stay quiet until released. */
export function heldContainers(): Set<string> {
  return new Set(Object.keys(kvGet<Record<string, { at: number }>>(HOLDS) ?? {}));
}

/** Hold a container at its version, or release it. True when that changed anything. */
export function setHold(name: string, on: boolean): boolean {
  const all = kvGet<Record<string, { at: number }>>(HOLDS) ?? {};
  if (on === name in all) return false;
  if (on) all[name] = { at: Date.now() };
  else delete all[name];
  kvSet(HOLDS, all);
  return true;
}

/** Flag one container as Diun would: Patchboard found a newer image itself. A mark already there stays as it is. */
export function flagUpdate(c: Container, link?: string, source: Stored['source'] = 'registry'): boolean {
  const all = kvGet<Record<string, Stored>>(KEY) ?? {};
  if (all[c.name]) return false;
  all[c.name] = { image: c.image, at: Date.now(), link, imageIdAtNotice: c.imageId, source };
  kvSet(KEY, all);
  return true;
}

/** Clear one container's mark: it runs the newest image, or someone dismissed it. `only`: clear it only if that one made it. */
export function clearUpdate(name: string, only?: Stored['source']): boolean {
  const all = kvGet<Record<string, Stored>>(KEY) ?? {};
  if (!(name in all)) return false;
  if (only && all[name].source !== only) return false;
  delete all[name];
  kvSet(KEY, all);
  return true;
}
