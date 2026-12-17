// Patchboard's own look at the registries, beside Diun. Every few hours it asks
// each image's registry whether the tag a container runs has moved on, and
// marks an update Diun didn't report. Diun leads: a mark Diun made stays until
// the update is applied, and this look clears only the marks it made itself.
// What it couldn't check stays quiet, listed in Settings, never an alert.

import type { Container, RegistryCheck, RegistryCheckSummary } from '../shared/types.ts';
import { kvGet, kvSet } from './db.ts';
import { RegistryClient, parseImageRef, type Answer, type LocalImage, type Login } from './registry.ts';
import { clearUpdate, flagUpdate } from './updates.ts';

const KEY = 'registry-checks';
const AT_ONCE = 4;

export interface WatchDeps {
  client: RegistryClient;
  inspect: (name: string, imageId: string) => Promise<LocalImage>;
  /** Patchboard's own container, which its hourly check covers. */
  self?: string | null;
  now?: () => number;
}

/** "ghcr.io=me:token, registry.example.com=bot:secret" -> a sign-in per registry host. */
export function parseLogins(text: string | undefined): Map<string, Login> {
  const out = new Map<string, Login>();
  for (const part of (text ?? '').split(/[,\n]/)) {
    const m = /^\s*([^=\s]+)\s*=\s*([^:\s]+):(\S+)\s*$/.exec(part);
    if (!m) continue;
    const host = m[1].toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '');
    out.set(host === 'docker.io' || host === 'index.docker.io' ? 'registry-1.docker.io' : host, { user: m[2], secret: m[3] });
  }
  return out;
}

/** Runs fn over items, at most `n` at a time. */
async function pool<T>(items: T[], n: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}

/**
 * Check every container's image once. Containers on the same image share one
 * look. Returns true when an update mark changed.
 */
export async function checkImages(containers: Container[], deps: WatchDeps): Promise<boolean> {
  const now = deps.now ?? Date.now;
  const groups = new Map<string, Container[]>();
  for (const c of containers) {
    if (c.name === deps.self || !c.imageId || !c.image) continue;
    const key = `${c.host ?? ''}\n${c.image}\n${c.imageId}`;
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  const results: Record<string, RegistryCheck> = {};
  let changed = false;
  await pool([...groups.values()], AT_ONCE, async (group) => {
    const first = group[0];
    let answer: Answer;
    if (!parseImageRef(first.image)) {
      answer = { state: 'unknown', reason: first.image.includes('@') ? 'Pinned to a digest, so it never moves.' : 'Built here, so there is nothing to compare.' };
    } else {
      try {
        answer = await deps.client.check(first.image, await deps.inspect(first.name, first.imageId!));
      } catch {
        answer = { state: 'unknown', reason: 'Couldn’t read the image from Docker.' };
      }
    }
    for (const c of group) {
      results[c.name] = answer.state === 'unknown' ? { at: now(), image: c.image, state: 'unknown', reason: answer.reason } : { at: now(), image: c.image, state: answer.state };
      if (answer.state === 'newer') changed = flagUpdate(c, undefined, 'registry') || changed;
      if (answer.state === 'current') changed = clearUpdate(c.name, 'registry') || changed;
    }
  });
  kvSet(KEY, { at: now(), results });
  return changed;
}

/** The last look, for Settings: when, how many, and what it couldn't check. */
export function registrySummary(): RegistryCheckSummary | null {
  const last = kvGet<{ at: number; results: Record<string, RegistryCheck> }>(KEY);
  if (!last) return null;
  const list = Object.entries(last.results);
  return {
    at: last.at,
    checked: list.length,
    newer: list.filter(([, r]) => r.state === 'newer').map(([name]) => name).sort(),
    unknown: list
      .filter(([, r]) => r.state === 'unknown')
      .map(([name, r]) => ({ name, reason: r.reason ?? '' }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}
