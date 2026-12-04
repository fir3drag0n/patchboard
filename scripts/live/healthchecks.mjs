// Healthchecks for scripts/check-live.mjs: the last 2.x release and the
// latest, self-hosted. Seven checks, one in each state a job can be in, and
// the adapter has to tell them apart, most of all the two kinds of down.
import assert from 'node:assert/strict';

export const targets = [
  { name: 'Healthchecks 2.10', url: 'http://127.0.0.1:38251', service: 'old' },
  { name: 'Healthchecks latest', url: 'http://127.0.0.1:38250', service: 'latest' },
];

const WRITE_KEY = 'patchboard-live-check-read-write';
const READ_KEY = 'patchboard-live-check-read-only0';

export async function ready(target) {
  const res = await fetch(`${target.url}/api/v3/status/`, { signal: AbortSignal.timeout(4000) });
  return res.ok;
}

// Healthchecks has no API for making an account, so its own manage.py does it.
const ACCOUNT = `
from django.contrib.auth.models import User
from hc.accounts.models import Project
user = User.objects.create_user("live", "live@example.org", "patchboard-live-check")
Project.objects.create(owner=user, name="Live check", api_key="${WRITE_KEY}", api_key_readonly="${READ_KEY}")
`;

/** Moves a check's last ping into the past: nobody can wait an hour for a job to go quiet. */
const backdating = (uuid, seconds) => `
from datetime import timedelta
from django.utils.timezone import now
from hc.api.models import Check
check = Check.objects.get(code="${uuid}")
check.last_ping = now() - timedelta(seconds=${seconds})
check.save()
print(int(check.last_ping.timestamp()))
`;

export async function check(target, { withSettings, exec }) {
  const { healthchecksAdapter } = await import('../../server/adapters/monitors.ts');
  const read = (key) => withSettings({ HEALTHCHECKS_URL: target.url, HEALTHCHECKS_KEY: key }, () => healthchecksAdapter().fetch());
  const api = async (method, path, body) => {
    const res = await fetch(`${target.url}${path}`, { method, headers: { 'X-Api-Key': WRITE_KEY, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
    const text = await res.text();
    assert(res.ok, `${method} ${path} answered ${res.status}: ${text.slice(0, 200)}`);
    return text.startsWith('{') ? JSON.parse(text) : text;
  };
  const uuid = (made) => made.ping_url.split('/').at(-1);
  const backdate = (made, seconds) => Number(exec(target.service, './manage.py', 'shell', '-c', backdating(uuid(made), seconds)).trim().split('\n').at(-1)) * 1000;

  exec(target.service, './manage.py', 'shell', '-c', ACCOUNT);
  assert.deepEqual(await read(READ_KEY), { link: target.url, monitors: [] });

  // Each job is due every hour, with an hour of grace.
  const made = {};
  for (const name of ['Up job', 'Started job', 'Failed job', 'Quiet job', 'Late job', 'Paused job', 'New job']) {
    made[name] = await api('POST', '/api/v3/checks/', { name, tags: 'live nightly', timeout: 3600, grace: 3600 });
  }
  await api('GET', `/ping/${uuid(made['Up job'])}`);
  await api('GET', `/ping/${uuid(made['Started job'])}/start`);
  await api('GET', `/ping/${uuid(made['Failed job'])}/fail`);
  await api('GET', `/ping/${uuid(made['Quiet job'])}`);
  await api('GET', `/ping/${uuid(made['Late job'])}`);
  await api('GET', `/ping/${uuid(made['Paused job'])}`);
  await api('POST', `/api/v3/checks/${uuid(made['Paused job'])}/pause`);
  // Three hours of silence is past the hour of grace; ninety minutes is inside it.
  const quietSince = backdate(made['Quiet job'], 3 * 3600);
  backdate(made['Late job'], 90 * 60);

  const started = Date.now();
  const listed = await (await fetch(`${target.url}/api/v3/checks/`, { headers: { 'X-Api-Key': READ_KEY } })).json();
  const keys = listed.checks.map((c) => c.unique_key);
  const { link, monitors } = await read(READ_KEY);
  assert.equal(link, target.url);
  const by = Object.fromEntries(monitors.map((m) => [m.name, m]));
  const failedSince = by['Failed job']?.since;

  // Both faults are worth seeing in one run, so neither stops the other.
  const wrong = [];
  const expect = (what, test) => {
    try {
      test();
    } catch (err) {
      wrong.push(`${what}: ${err.message.split('\n').slice(0, 1).join(' ').replace(/\s+/g, ' ')}`);
    }
  };

  expect('what a read-only key reads', () => {
    assert.deepEqual(
      monitors.map((m) => [m.name, m.group, m.status, m.since, m.msg]),
      [
        ['Up job', 'live nightly', 'up', undefined, undefined],
        // A job that has started and never finished is still "new" to Healthchecks.
        ['Started job', 'live nightly', 'unknown', undefined, undefined],
        ['Failed job', 'live nightly', 'down', failedSince, undefined],
        ['Quiet job', 'live nightly', 'down', quietSince, undefined],
        ['Late job', 'live nightly', 'pending', undefined, undefined],
        ['Paused job', 'live nightly', 'maintenance', undefined, undefined],
        ['New job', 'live nightly', 'unknown', undefined, undefined],
      ],
    );
    assert(failedSince <= started && failedSince > started - 120_000, `a job that failed just now has been down since ${new Date(failedSince).toISOString()}`);
    // A read-only key gets no UUID, only a hash of it.
    assert.deepEqual(monitors.map((m) => m.id), keys.map((k) => `hc-${k}`));
    assert.equal(new Set(keys).size, 7);
    assert(monitors.every((m) => m.beats.length === 0));
  });

  // Down two ways: one job pinged /fail on time, the other went quiet.
  expect('the two kinds of down', () => {
    assert.equal(by['Quiet job'].reported, undefined, 'a job that went quiet reads as one that said it failed');
    assert.equal(by['Failed job'].reported, true, 'a job that pinged /fail on time does not read as one that said it failed');
  });

  // The read-write key works too, and the same checks must still be told apart.
  const full = await read(WRITE_KEY);
  expect('what a read-write key reads', () => {
    assert.deepEqual(full.monitors.map((m) => [m.name, m.status]), monitors.map((m) => [m.name, m.status]));
    assert.equal(new Set(full.monitors.map((m) => m.id)).size, 7, `seven checks do not have seven ids, the first is "${full.monitors[0].id}"`);
  });

  const err = await read('not-a-key').then(() => null, (e) => e);
  expect('a wrong key', () => {
    assert(err, 'Healthchecks answered a wrong key');
    assert.match(err.message, /^HTTP 401\b/);
    assert(!err.message.includes('127.0.0.1'), `the error names the address: ${err.message}`);
  });
  assert(!wrong.length, wrong.join(' | '));

  const version = exec(target.service, './manage.py', 'shell', '-c', 'from django.conf import settings; print(settings.VERSION)').trim().split('\n').at(-1);
  return `7 checks: 1 up, 2 down (one said so itself), 1 late, 1 paused, 2 not yet run (it reports ${version})`;
}
