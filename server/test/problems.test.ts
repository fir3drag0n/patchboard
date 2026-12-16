import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { classify, ProblemFeed, type ProblemLine } from '../problems.ts';

test('only lines that say something went wrong count, and "no errors" is not one', () => {
  assert.equal(classify('[ERR] Jellyfin.Api: Token is required'), 'error');
  // The app's own level wins over words in its message.
  assert.equal(classify('[10:10:52] [WRN] [10] Emby.Server.Implementations.HttpServer.WebSocketConnection: WS 172.16.4.2 error receiving data'), 'warn');
  assert.equal(classify('{"level":"warn","error":"context deadline exceeded","message":"failed to inspect container"}'), 'warn');
  assert.equal(classify('[12:00:00] [INF] [4] Scan finished: 0 errors'), null);
  assert.equal(classify('level=error msg="dial tcp: connection refused"'), 'error');
  assert.equal(classify('FATAL open /downloads/complete: permission denied'), 'error');
  assert.equal(classify('Request failed with status 502'), 'error');
  assert.equal(classify('[Warn] RssSync: Indexer is unavailable'), 'warn');
  assert.equal(classify('2026-11-11 WRN slow query'), 'warn');
  for (const fine of ['Scrub finished, no errors', 'errors: 0, warnings: 0', 'Completed with 0 failures', 'GET /health 200 2ms', 'Terror in the Aisles', 'Queue: 0 waiting, 0 queued, 0 extracting, 0 extracted, 0 imported, 0 failed, 0 deleted']) {
    assert.equal(classify(fine), null, fine);
  }
  assert.equal(classify('panic: runtime error, 0 errors before this'), 'error', 'a panic still counts');
  // A Python traceback counts once: its frames name files, its last line names the error.
  assert.equal(classify('Traceback (most recent call last):'), null);
  assert.equal(classify('  File "/app/.venv/lib/python3.12/site-packages/errors.py", line 41, in raise_for_error'), null);
  assert.equal(classify('requests.exceptions.ConnectionError: Max retries exceeded'), 'error');
});

test('the feed follows running containers, masks keys, keeps a backlog, and holds a flood back', async () => {
  const emitters = new Map<string, (text: string) => void>();
  const follow = (name: string, _tail: number, onLine: (l: { stream: 'out' | 'err'; text: string; at?: number }) => void, signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      emitters.set(name, (text) => onLine({ stream: 'out', text, at: 1 }));
      signal.addEventListener('abort', () => resolve());
    });
  const feed = new ProblemFeed(() => ['sonarr', 'immich'], follow, () => 60_000);
  const seen: ProblemLine[] = [];
  const sub = feed.subscribe((l) => seen.push(l));
  assert.deepEqual([...emitters.keys()], ['sonarr', 'immich']);

  emitters.get('sonarr')!('[Info] RSS sync done');
  emitters.get('sonarr')!('[Error] Grab failed https://tracker.example/dl?torrent_pass=abc123');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].container, 'sonarr');
  assert.match(seen[0].text, /torrent_pass=••••/);

  for (let i = 0; i < 40; i++) emitters.get('immich')!(`WARN retry ${i}`);
  assert.equal(seen.filter((l) => l.container === 'immich').length, 12, 'twelve a minute from one container');

  // A JSON line longer than the cut keeps its message, which came last.
  const long = JSON.stringify({ level: 'warn', book_id: 'x'.repeat(40), title: 'A very long title '.repeat(12), author: 'Someone', error: 'found by title/author only', message: 'Book matched loosely' });
  emitters.get('sonarr')!(long);
  assert.equal(seen.at(-1)!.text, 'Book matched loosely: found by title/author only');

  const late = feed.subscribe(() => undefined);
  assert.equal(late.backlog.length, 14, 'a new screen gets what was already seen');
  sub.unsubscribe();
  late.unsubscribe();
  feed.stop();
});

test('a container followed again adds only lines it has not sent, nothing older than a day, in time order', async () => {
  const H = 3_600_000;
  let now = 100 * H;
  // Each follow replays the container's whole log, as Docker's tail does, then waits.
  const logs = new Map<string, { text: string; at: number }[]>([
    ['sonarr', [{ text: '[Error] Indexer 19 returned 404', at: now - 30 * H }, { text: '[Warn] RSS sync gap', at: now - 2 * H }]],
    ['plex', [{ text: 'ERROR: database is locked', at: now - H }]],
  ]);
  const stops = new Map<string, () => void>();
  const follow = (name: string, _tail: number, onLine: (l: { stream: 'out' | 'err'; text: string; at?: number }) => void, signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      for (const l of logs.get(name) ?? []) onLine({ stream: 'out', ...l });
      stops.set(name, resolve);
      signal.addEventListener('abort', () => resolve());
    });
  const feed = new ProblemFeed(() => [...logs.keys()], follow, () => now);
  try {
    const seen: ProblemLine[] = [];
    const sub = feed.subscribe((l) => seen.push(l));
    assert.deepEqual(seen.map((l) => l.text), ['[Warn] RSS sync gap', 'ERROR: database is locked'], 'the 30-hour-old line is left out');

    // Sonarr restarts: its stream ends, and the next scan follows it again.
    logs.get('sonarr')!.push({ text: '[Error] Import failed', at: now - 1000 });
    stops.get('sonarr')!();
    await new Promise((r) => setImmediate(r));
    now += 60_000;
    (feed as unknown as { scan: () => void }).scan();
    assert.deepEqual(seen.map((l) => l.text), ['[Warn] RSS sync gap', 'ERROR: database is locked', '[Error] Import failed'], 'only the new line');

    // Every screen leaves, the feed stops, and a new screen starts it again.
    sub.unsubscribe();
    feed.stop();
    const again: ProblemLine[] = [];
    const next = feed.subscribe((l) => again.push(l));
    assert.equal(again.length, 0, 'nothing sent twice');
    assert.deepEqual(next.backlog.map((l) => l.text), ['[Warn] RSS sync gap', 'ERROR: database is locked', '[Error] Import failed'], 'the backlog is in time order');

    // A day later the old lines have aged out of what a new screen is sent.
    now += 24 * H;
    assert.deepEqual(feed.subscribe(() => undefined).backlog, []);
    next.unsubscribe();
  } finally {
    feed.stop();
  }
});
