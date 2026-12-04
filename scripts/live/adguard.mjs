// AdGuard Home for scripts/check-live.mjs: the release that brought the timed
// pause and the latest. Each starts with no queries, so five lookups made
// inside the container, one of them for a domain the adapter itself blocked,
// have to come back as exactly five queries and one block.
import assert from 'node:assert/strict';

export const targets = [
  { name: 'AdGuard Home 0.107.29', url: 'http://127.0.0.1:38243', service: 'old' },
  { name: 'AdGuard Home latest', url: 'http://127.0.0.1:38242', service: 'latest' },
];

const USER = 'admin';
const PASSWORD = 'patchboard-live-check';
const KNOWN = 'known.patchboard.test';
const DENIED = 'denied.patchboard.test';

/** Up once the API answers at all: a refusal without a sign-in is an answer. */
export async function ready(target) {
  const res = await fetch(`${target.url}/control/status`, { signal: AbortSignal.timeout(4000) });
  return res.status < 500;
}

export async function check(target, { until, withSettings, exec }) {
  const { adguardClient } = await import('../../server/adapters/dns.ts');
  const client = (username, password) => withSettings({ ADGUARD_URL: target.url, ...(username ? { ADGUARD_USERNAME: username, ADGUARD_PASSWORD: password } : {}) }, async () => adguardClient());
  const basic = { Authorization: `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString('base64')}` };
  const lookup = (name) => exec(target.service, 'nslookup', '-type=a', name, '127.0.0.1');

  const adguard = await client(USER, PASSWORD);
  assert.deepEqual(await adguard.adapter.fetch(), { kind: 'adguard', queries: 0, blocked: 0, pct: 0, protecting: true, resumesAt: undefined });
  assert.deepEqual(await adguard.domains.lists(), { allow: [], deny: [], other: 0 });

  // A name AdGuard Home answers by itself, so the check's queries never
  // leave the container.
  const added = await fetch(`${target.url}/control/rewrite/add`, { method: 'POST', headers: { ...basic, 'Content-Type': 'application/json' }, body: JSON.stringify({ domain: KNOWN, answer: '192.0.2.10' }) });
  assert(added.ok, `POST /control/rewrite/add answered ${added.status}`);
  await adguard.domains.put(DENIED, 'deny');
  assert.deepEqual(await adguard.domains.lists(), { allow: [], deny: [DENIED], other: 0 });

  for (let n = 0; n < 4; n++) assert.match(lookup(KNOWN), /192\.0\.2\.10/);
  assert.match(lookup(DENIED), /0\.0\.0\.0/);
  await until(async () => (await adguard.adapter.fetch()).queries === 5, 'AdGuard Home counted five queries', 30);
  const counted = await adguard.adapter.fetch();
  assert.deepEqual(counted, { kind: 'adguard', queries: 5, blocked: 1, pct: 20, protecting: true, resumesAt: undefined });

  await until(async () => (await adguard.domains.log({})).length === 5, 'five queries in the log', 30);
  const log = await adguard.domains.log({});
  assert.deepEqual(log.map((q) => [q.domain, q.blocked, q.by]), [[DENIED, true, 'yours'], ...Array(4).fill([KNOWN, false, undefined])]);
  for (const q of log) {
    assert(Math.abs(q.at - Date.now()) < 120_000, `a query from just now is dated ${new Date(q.at).toISOString()}`);
    assert.equal(q.client, 'localhost');
  }
  assert.deepEqual((await adguard.domains.log({ blocked: true })).map((q) => q.domain), [DENIED]);
  assert.equal((await adguard.domains.log({ search: 'known' })).length, 4);

  // A pause carries its timer; resuming clears it.
  await adguard.dns(5);
  const paused = await adguard.adapter.fetch();
  assert.equal(paused.protecting, false);
  const left = paused.resumesAt - Date.now();
  assert(left > 280_000 && left <= 300_000, `a 5 minute pause has ${left} ms left`);
  await adguard.dns(null);
  const resumed = await adguard.adapter.fetch();
  assert.equal(resumed.protecting, true);
  assert.equal(resumed.resumesAt, undefined);

  await adguard.domains.put(DENIED, 'allow');
  assert.deepEqual(await adguard.domains.lists(), { allow: [DENIED], deny: [], other: 0 });
  await adguard.domains.put(DENIED, null);
  assert.deepEqual(await adguard.domains.lists(), { allow: [], deny: [], other: 0 });

  // Older releases answer a bad sign-in with 403, newer ones with 401.
  for (const [username, password] of [[USER, 'not-the-password'], ['', '']]) {
    const err = await (await client(username, password)).adapter.fetch().then(() => null, (e) => e);
    assert(err, `AdGuard Home answered with ${username ? 'a wrong' : 'no'} password`);
    assert.match(err.message, /^HTTP 40[13]\b/);
    assert(!err.message.includes('127.0.0.1'), `the error names the address: ${err.message}`);
  }

  const { version } = await (await fetch(`${target.url}/control/status`, { headers: basic })).json();
  return `${counted.queries} queries, ${counted.blocked} blocked (${counted.pct}%), pause and lists work (it reports ${version})`;
}
