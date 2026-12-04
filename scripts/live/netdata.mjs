// Netdata for scripts/check-live.mjs: version 1 and the latest release, each
// with two alarms raised on purpose and one that stays clear.
import assert from 'node:assert/strict';

export const targets = [
  { name: 'Netdata 1.47.5', url: 'http://127.0.0.1:38265', hostname: 'live-check-one' },
  { name: 'Netdata latest', url: 'http://127.0.0.1:38264', hostname: 'live-check-latest' },
];

export async function ready(target) {
  const res = await fetch(`${target.url}/api/v1/info`, { signal: AbortSignal.timeout(4000) });
  return res.ok;
}

export async function check(target, { until, withSettings }) {
  const { netdataAdapter } = await import('../../server/adapters/monitoring.ts');
  const read = () => withSettings({ NETDATA_URL: `${target.url}/` }, () => netdataAdapter().fetch());
  const mine = (data) => data.alerts.filter((a) => a.id.includes('live_check')).sort((a, b) => a.id.localeCompare(b.id));

  // Netdata holds new alarms back for a short while after it starts.
  await until(async () => mine(await read()).length === 2, 'both live check alarms raised', 180);
  const started = Date.now();
  const data = await read();
  assert.equal(data.webUrl, target.url);
  const [critical, warning] = mine(data);
  // The chart counts seconds, so Netdata words the made-up values 42 and 43 as durations.
  for (const [alert, id, name, severity, value] of [
    [critical, 'system.uptime.live_check_critical', 'Live check critical', 'critical', '00:00:43'],
    [warning, 'system.uptime.live_check_warning', 'Live check warning', 'warn', '00:00:42'],
  ]) {
    const { since, ...rest } = alert;
    assert.deepEqual(rest, { id, name, severity, detail: `${value} on system.uptime`, instance: target.hostname });
    assert(since > started - 10 * 60_000 && since <= started + 5000, `${id} raised at ${since}, not in the last ten minutes`);
  }
  // Anything else a busy machine raises is fine, as long as it is a warning or a critical with a name.
  for (const a of data.alerts) assert(a.name && ['warn', 'critical'].includes(a.severity), `odd alert ${JSON.stringify(a)}`);

  const { version } = await (await fetch(`${target.url}/api/v1/info`)).json();
  return `${data.alerts.length} raised alarms, the 2 seeded ones read exactly, the clear one left out (it reports ${version})`;
}
