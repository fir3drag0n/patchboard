// The Monitor feed: when two lines are the same news, and what is muted.
// A mute keeps a container, or one message from it, out of the feed on
// every screen. Home and alerts still see everything.

import type { FeedMute } from './types.ts';

/** A message without its numbers, ids and quoted values: two lines with the same shape are the same news. */
export function feedShape(who: string, text: string): string {
  const bare = text
    .toLowerCase()
    .replace(/"[^"]*"|'[^']*'/g, '"')
    .replace(/[0-9a-f]{8,}|\d+(?:[.,:]\d+)*/g, '#')
    .slice(0, 90);
  return `${who}|${bare}`;
}

/** A JSON log line's message, with its error when it has one, or undefined when the line isn't JSON with either. */
export function jsonMessage(text: string): string | undefined {
  const t = text.trim();
  if (!t.startsWith('{')) return undefined;
  try {
    const o = JSON.parse(t) as Record<string, unknown>;
    const msg = [o.message, o.msg, o.Message].find((v): v is string => typeof v === 'string');
    const err = [o.error, o.err].find((v): v is string => typeof v === 'string');
    if (!msg && !err) return undefined;
    return [msg, err].filter(Boolean).join(': ');
  } catch {
    return undefined;
  }
}

/** Whether a line from `who` saying `text` is muted, as a whole container or as that message. */
export function feedMuted(mutes: readonly FeedMute[] | undefined, who: string, text: string): boolean {
  if (!mutes?.length) return false;
  let shape: string | undefined;
  return mutes.some((m) => m.who === who && (!m.shape || m.shape === (shape ??= feedShape(who, text))));
}

/** The mutes with one added or taken away. A container mute takes the place of that container's message mutes. */
export function withMute(list: readonly FeedMute[], m: { who: string; shape?: string; sample?: string }, mute: boolean, at: number): FeedMute[] {
  const same = (x: FeedMute) => x.who === m.who && (x.shape ?? '') === (m.shape ?? '');
  const rest = list.filter((x) => !same(x) && !(mute && !m.shape && x.who === m.who));
  if (!mute) return rest;
  return [...rest, { who: m.who, ...(m.shape ? { shape: m.shape, ...(m.sample ? { sample: m.sample } : {}) } : {}), at }].slice(-200);
}
