// Gatus for scripts/check-live.mjs: the last 4.x release and the latest.
// The compose file gives each three endpoints with a known fate: one up, one
// that answers with the wrong status, and one with nothing listening.
import assert from 'node:assert/strict';

export const targets = [
  { name: 'Gatus 4.3.2', url: 'http://127.0.0.1:38245' },
  { name: 'Gatus latest', url: 'http://127.0.0.1:38244' },
];

const statuses = async (target) => {
  const res = await fetch(`${target.url}/api/v1/endpoints/statuses`, { signal: AbortSignal.timeout(4000) });
  assert(res.ok, `GET /api/v1/endpoints/statuses answered ${res.status}`);
  return res.json();
};

export async function ready(target) {
  await statuses(target);
  return true;
}

export async function check(target, { until, withSettings }) {
  const { gatusAdapter } = await import('../../server/adapters/monitors.ts');
  const read = (url = target.url) => withSettings({ GATUS_URL: url }, () => gatusAdapter().fetch());

  // Two rounds, so a streak has a start that is not also its end.
  await until(async () => {
    const rows = await statuses(target);
    return rows.length === 3 && rows.every((r) => r.results?.length >= 2);
  }, 'two results for each of the three endpoints', 60);

  const started = Date.now();
  const { link, monitors } = await read();
  assert.equal(link, target.url);
  assert.deepEqual(monitors.map((m) => [m.id, m.name, m.group, m.status, m.uptime24]).sort(), [
    ['gatus-_nothing-listening', 'Nothing listening', '', 'down', 0],
    ['gatus-live_web', 'Web', 'live', 'up', 100],
    ['gatus-live_wrong-status', 'Wrong status', 'live', 'down', 0],
  ]);
  const by = Object.fromEntries(monitors.map((m) => [m.name, m]));
  assert.equal(by.Web.msg, undefined);
  // A failed condition is the reason when Gatus reached the endpoint; its
  // own error is the reason when it could not.
  assert.equal(by['Wrong status'].msg, '[STATUS] (200) == 418');
  assert.match(by['Nothing listening'].msg, /connection refused/);
  for (const m of monitors) {
    assert(m.beats.length >= 2 && m.beats.length <= 30, `${m.name} has ${m.beats.length} beats`);
    assert(m.beats.every((b) => b === m.status), `${m.name} is ${m.status} with beats ${m.beats}`);
    // Endpoints are checked every five seconds from a start under two minutes ago.
    assert(m.since < started && m.since > started - 120_000, `${m.name} has been ${m.status} since ${new Date(m.since).toISOString()}`);
    assert(Number.isInteger(m.ping) && m.ping >= 0 && m.ping < 5000, `${m.name} took ${m.ping} ms`);
  }

  // Gatus has no key to get wrong. A wrong address must still fail without
  // the address in the message.
  const err = await read(`${target.url}/not-gatus`).then(() => null, (e) => e);
  assert(err, 'a wrong address read as Gatus');
  assert.match(err.message, /^HTTP 404\b/);
  assert(!err.message.includes('127.0.0.1'), `the error names the address: ${err.message}`);

  return `${monitors.filter((m) => m.status === 'up').length} up, ${monitors.filter((m) => m.status === 'down').length} down of ${monitors.length} endpoints`;
}
