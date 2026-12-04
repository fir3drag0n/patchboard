// Navidrome for scripts/check-live.mjs: an album of two generated beeps, one
// of them "playing", and the adapter has to say who listens to what and which
// album was played last.
import assert from 'node:assert/strict';

export const targets = [
  { name: 'Navidrome 0.54.5', url: 'http://127.0.0.1:38224', service: 'old' },
  { name: 'Navidrome latest', url: 'http://127.0.0.1:38225', service: 'latest' },
];

const PASSWORD = 'patchboard-live-check';

export async function ready(target) {
  const res = await fetch(`${target.url}/ping`, { signal: AbortSignal.timeout(4000) });
  return res.ok;
}

export async function check(target, { until, withSettings, exec }) {
  const { navidromeAdapter } = await import('../../server/adapters/listening.ts');
  /** The Subsonic API as the admin, by plain password: the adapter's token sign-in is what is under test, not this. */
  const subsonic = async (method, params = {}) => {
    const q = new URLSearchParams({ u: 'admin', p: PASSWORD, v: '1.16.1', c: 'patchboard-live-check', f: 'json', ...params });
    const res = await fetch(`${target.url}/rest/${method}.view?${q}`, { signal: AbortSignal.timeout(20_000) });
    const body = (await res.json())['subsonic-response'];
    assert.equal(body.status, 'ok', `${method} answered ${JSON.stringify(body.error)}`);
    return body;
  };
  const read = (password = PASSWORD) => withSettings({ NAVIDROME_URL: target.url, NAVIDROME_USERNAME: 'admin', NAVIDROME_PASSWORD: password }, () => navidromeAdapter().fetch());

  // A new server lets whoever arrives first name the admin.
  const made = await fetch(`${target.url}/auth/createAdmin`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: PASSWORD }), signal: AbortSignal.timeout(20_000) });
  assert(made.ok, `createAdmin answered ${made.status}`);

  assert.deepEqual(await read(), { streams: [], albums: [] });

  // The image ships ffmpeg, so the music is made where it is needed and no
  // audio file has to live in this repository.
  for (const [n, name] of [[1, 'one'], [2, 'two']]) {
    exec(target.service, 'ffmpeg', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${n * 220}:duration=3`, '-metadata', `title=Live check ${name}`, '-metadata', 'artist=Patchboard', '-metadata', 'album=Live check album', '-metadata', `track=${n}`, `/music/${name}.mp3`);
  }
  await subsonic('startScan');
  const songs = async () => (await subsonic('search3', { query: 'Live check', songCount: '10', albumCount: '0', artistCount: '0' })).searchResult3?.song ?? [];
  await until(async () => (await songs()).length === 2, 'Navidrome scanned two tracks', 90);
  const one = (await songs()).find((s) => s.title === 'Live check one');
  assert(one, 'the first track is in the library');

  // In the library, never played: still nothing to show.
  assert.deepEqual(await read(), { streams: [], albums: [] });

  // "I started this track": what a player says when playback begins.
  await subsonic('scrobble', { id: one.id, submission: 'false' });
  assert.deepEqual((await read()).streams, [
    { user: 'admin', title: 'Live check one', subtitle: 'Patchboard, Live check album', progress: -1, durationSec: one.duration, state: 'playing', transcode: false },
  ]);
  assert(one.duration >= 2 && one.duration <= 4, `a three-second track reads as ${one.duration}s`);

  // "I finished it": the album now has a last-played time.
  const before = Date.now();
  await subsonic('scrobble', { id: one.id, submission: 'true' });
  const { albums } = await read();
  assert.equal(albums.length, 1);
  assert.deepEqual({ title: albums[0].title, artist: albums[0].artist }, { title: 'Live check album', artist: 'Patchboard' });
  assert(Math.abs(albums[0].at - before) < 120_000, `the album was played just now, and the adapter read ${albums[0].at}`);

  await assert.rejects(read('not-the-password'), (err) => {
    assert.match(err.message, /wrong username or password/i);
    assert(!err.message.includes('127.0.0.1'), `the error names the address: ${err.message}`);
    return true;
  });

  const { serverVersion } = await subsonic('ping');
  return `1 listening, ${albums.length} album played lately (it reports ${serverVersion})`;
}
