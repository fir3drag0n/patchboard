// Speedtest Tracker for scripts/check-live.mjs. It never runs a speed test:
// the check writes results with known speeds and times straight into the
// app, through the app's own models, and the adapter has to read them back.
import assert from 'node:assert/strict';

export const targets = [
  // 1.1.0 lets any token read results; later releases want results:read.
  { name: 'Speedtest Tracker 1.1.0', url: 'http://127.0.0.1:38249', service: 'old' },
  { name: 'Speedtest Tracker latest', url: 'http://127.0.0.1:38248', service: 'latest', scoped: true },
];

export async function ready(target) {
  const res = await fetch(`${target.url}/api/healthcheck`, { signal: AbortSignal.timeout(4000) });
  return res.ok;
}

// The app ships without tinker, so this boots it the way artisan does.
// String.raw keeps the backslashes in PHP's class names.
const BOOT = String.raw`
require '/app/www/vendor/autoload.php';
$app = require '/app/www/bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
`;

/** A token for the first user, limited to the abilities given. */
const TOKEN = String.raw`${BOOT}
echo App\Models\User::first()->createToken('Patchboard live check', array_slice($argv, 1))->plainTextToken;
`;

/**
 * One result: when (Unix seconds), status, download and upload in bytes a
 * second. Without events, so the app sends no notifications about it.
 */
const RESULT = String.raw`${BOOT}
[$at, $status, $down, $up] = [(int) $argv[1], $argv[2], (int) $argv[3], (int) $argv[4]];
$ok = $status === 'completed';
App\Models\Result::withoutEvents(fn () => App\Models\Result::forceCreate([
    'service' => 'ookla',
    'status' => $status,
    'scheduled' => false,
    'ping' => $ok ? 12.34 : null,
    'download' => $ok ? $down : null,
    'upload' => $ok ? $up : null,
    'data' => $ok ? [
        'isp' => 'Live Check ISP',
        'packetLoss' => 0.26,
        'ping' => ['latency' => 12.34, 'jitter' => 1.26],
        'download' => ['bandwidth' => $down],
        'upload' => ['bandwidth' => $up],
        'server' => ['name' => 'Live Check', 'location' => 'Testville'],
    ] : ['level' => 'error', 'message' => 'Live check: a test that failed'],
    'created_at' => Illuminate\Support\Carbon::createFromTimestampUTC($at),
    'updated_at' => Illuminate\Support\Carbon::createFromTimestampUTC($at),
]));
`;

const MINUTE = 60;
const good = { down: 100, up: 20, ping: 12.3, jitter: 1.3, loss: 0.3, healthy: undefined, server: 'Live Check, Testville', isp: 'Live Check ISP' };

export async function check(target, { withSettings, exec }) {
  const { speedtestAdapter } = await import('../../server/adapters/speedtest.ts');
  const read = (token) => withSettings({ SPEEDTEST_URL: target.url, SPEEDTEST_TOKEN: token }, () => speedtestAdapter().fetch());
  const php = (code, ...args) => exec(target.service, 'php', '-r', code, ...args.map(String)).trim();
  const result = (at, status, down, up) => php(RESULT, at, status, down, up);

  // The ability the settings page tells people to grant, and nothing more.
  const token = php(TOKEN, 'results:read');
  assert.deepEqual(await read(token), { latest: null, lastFailed: undefined, runs: [] });

  // 12,500,000 bytes a second is 100 Mbps; 2,500,000 is 20. One result from
  // two days ago, then 40 across the last 20 hours: more than one page of the
  // app's default size, and all of them belong on the last-day line.
  const now = Math.floor(Date.now() / 1000);
  result(now - 2 * 24 * 60 * MINUTE, 'completed', 6_250_000, 1_250_000);
  for (let n = 40; n >= 2; n--) result(now - n * 30 * MINUTE, 'completed', 12_500_000, 2_500_000);
  result(now - 30 * MINUTE, 'completed', 25_000_000, 5_000_000);

  const filled = await read(token);
  assert.deepEqual(filled.latest, { ...good, at: (now - 30 * MINUTE) * 1000, down: 200, up: 40 });
  assert.equal(filled.lastFailed, undefined);
  assert.equal(filled.runs.length, 40);
  assert.deepEqual(filled.runs[0], { ...good, at: (now - 40 * 30 * MINUTE) * 1000 });
  assert.deepEqual(filled.runs.at(-1), filled.latest);

  // A failed test is a failure, not a zero: the last good run stays the latest.
  result(now - 5 * MINUTE, 'failed', 0, 0);
  const failed = await read(token);
  assert.deepEqual(failed.latest, filled.latest);
  assert.equal(failed.lastFailed, (now - 5 * MINUTE) * 1000);
  assert.equal(failed.runs.length, 40);

  const refused = [['not-a-token', /^HTTP 401\b/]];
  if (target.scoped) refused.push([php(TOKEN, 'speedtests:run'), /^HTTP 403\b/]);
  for (const [bad, expected] of refused) {
    const err = await read(bad).then(() => null, (e) => e);
    assert(err, 'Speedtest Tracker answered a token that may not read results');
    assert.match(err.message, expected);
    assert(!err.message.includes('127.0.0.1'), `the error names the address: ${err.message}`);
  }

  const version = php(String.raw`${BOOT} echo config('speedtest.build_version');`);
  return `latest ${failed.latest.down} down, ${failed.latest.up} up, ${failed.runs.length} runs in the last day, one failure seen (it reports ${version})`;
}
