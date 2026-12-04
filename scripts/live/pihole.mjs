// Pi-hole for scripts/check-live.mjs: the first v6 release and the latest.
// Each starts with no queries, so five lookups made inside the container,
// one of them for a domain the adapter itself put on the deny list, have to
// come back as exactly five queries and one block.
import assert from 'node:assert/strict';

export const targets = [
  // FTL 6.0 has two faults of its own in GET /api/queries, both gone by the
  // latest release: it never returns the first query made after it starts
  // (id 0), though the summary counts it, and it does not return queries
  // made in the same second newest first.
  { name: 'Pi-hole 6.0 (2025.02.1)', url: 'http://127.0.0.1:38241', service: 'old', oldLog: true },
  { name: 'Pi-hole latest', url: 'http://127.0.0.1:38240', service: 'latest' },
];

const PASSWORD = 'patchboard-live-check';
// The compose file gives Pi-hole a local answer for this name.
const KNOWN = 'known.patchboard.test';
const DENIED = 'denied.patchboard.test';

/** Up once the API answers at all: 401 without a session is an answer. */
export async function ready(target) {
  const res = await fetch(`${target.url}/api/auth`, { signal: AbortSignal.timeout(4000) });
  return res.status < 500;
}

export async function check(target, { until, withSettings, exec }) {
  const { piholeClient } = await import('../../server/adapters/dns.ts');
  const client = (password) => withSettings({ PIHOLE_URL: target.url, ...(password ? { PIHOLE_PASSWORD: password } : {}) }, async () => piholeClient());
  const dig = (name) => exec(target.service, 'dig', '+short', '+tries=1', '@127.0.0.1', name, 'A').trim();

  const pihole = await client(PASSWORD);
  const logged = target.oldLog ? 3 : 4;
  // The API answers a moment before Pi-hole has opened its lists: until
  // then, reading them is a 400.
  await until(() => pihole.domains.lists(), 'Pi-hole reading its lists', 60);
  const fresh = await pihole.adapter.fetch();
  // The blocklist downloads while the check runs, so its size is not fixed.
  assert(Number.isInteger(fresh.listSize) && fresh.listSize >= 0, `listSize is ${fresh.listSize}`);
  assert.deepEqual(fresh, { kind: 'pihole', queries: 0, blocked: 0, pct: 0, protecting: true, resumesAt: undefined, listSize: fresh.listSize });
  assert.deepEqual(await pihole.domains.lists(), { allow: [], deny: [] });

  await pihole.domains.put(DENIED, 'deny');
  assert.deepEqual(await pihole.domains.lists(), { allow: [], deny: [DENIED] });

  for (let n = 0; n < 4; n++) assert.equal(dig(KNOWN), '192.0.2.10');
  // Pi-hole takes a moment to load a list change; until then it forwards the
  // name upstream, so wait here rather than count a query that was not blocked.
  await until(async () => (await pihole.adapter.fetch()).queries === 4, 'Pi-hole counted four queries', 30);
  assert.equal(dig(DENIED), '0.0.0.0');
  await until(async () => (await pihole.adapter.fetch()).queries === 5, 'Pi-hole counted five queries', 30);
  const counted = await pihole.adapter.fetch();
  assert.deepEqual(counted, { kind: 'pihole', queries: 5, blocked: 1, pct: 20, protecting: true, resumesAt: undefined, listSize: counted.listSize });

  // The summary counts a query at once; the log shows it a second or so later.
  await until(async () => (await pihole.domains.log({})).length === logged + 1, 'every query in the log', 30);
  const log = await pihole.domains.log({});
  const newestFirst = target.oldLog ? log.toSorted((a, b) => b.at - a.at) : log;
  assert.deepEqual(newestFirst.map((q) => [q.domain, q.blocked, q.by]), [[DENIED, true, 'yours'], ...Array(logged).fill([KNOWN, false, undefined])]);
  for (const q of log) {
    assert(Math.abs(q.at - Date.now()) < 120_000, `a query from just now is dated ${new Date(q.at).toISOString()}`);
    // Name lookups are off in the compose file, so the address stands in.
    assert.equal(q.client, '127.0.0.1');
  }
  assert.deepEqual((await pihole.domains.log({ blocked: true })).map((q) => q.domain), [DENIED]);
  assert.equal((await pihole.domains.log({ search: 'known' })).length, logged);

  // A pause carries its timer; resuming clears it.
  await pihole.dns(5);
  const paused = await pihole.adapter.fetch();
  assert.equal(paused.protecting, false);
  const left = paused.resumesAt - Date.now();
  assert(left > 280_000 && left <= 300_000, `a 5 minute pause has ${left} ms left`);
  await pihole.dns(null);
  const resumed = await pihole.adapter.fetch();
  assert.equal(resumed.protecting, true);
  assert.equal(resumed.resumesAt, undefined);

  await pihole.domains.put(DENIED, 'allow');
  assert.deepEqual(await pihole.domains.lists(), { allow: [DENIED], deny: [] });
  await pihole.domains.put(DENIED, null);
  assert.deepEqual(await pihole.domains.lists(), { allow: [], deny: [] });

  for (const [password, expected] of [['not-the-password', /^Pi-hole refused the password$/], ['', /^HTTP 401\b/]]) {
    const err = await (await client(password)).adapter.fetch().then(() => null, (e) => e);
    assert(err, `Pi-hole answered with ${password ? 'a wrong' : 'no'} password`);
    assert.match(err.message, expected);
    assert(!err.message.includes('127.0.0.1'), `the error names the address: ${err.message}`);
  }

  const { session } = await (await fetch(`${target.url}/api/auth`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) })).json();
  const { version } = await (await fetch(`${target.url}/api/info/version`, { headers: { 'X-FTL-SID': session.sid } })).json();
  return `${counted.queries} queries, ${counted.blocked} blocked (${counted.pct}%), pause and lists work (FTL ${version.ftl.local.version}, image ${version.docker.local})`;
}
