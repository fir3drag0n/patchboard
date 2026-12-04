// Prometheus and Alertmanager for scripts/check-live.mjs. Prometheus has one
// alert that always fires, one for a target that is down and one that stays
// pending; Alertmanager gets the same alerts and then a silence.
import assert from 'node:assert/strict';

export const targets = [
  { name: 'Prometheus 2.53.5', url: 'http://127.0.0.1:38267' },
  { name: 'Prometheus latest', url: 'http://127.0.0.1:38266' },
  { name: 'Alertmanager latest', url: 'http://127.0.0.1:38268', alertmanager: true },
];

// Nothing listens here.
const DEAD = 'http://127.0.0.1:38289';

export async function ready(target) {
  const res = await fetch(`${target.url}/-/ready`, { signal: AbortSignal.timeout(4000) });
  return res.ok;
}

const FIRING = { id: 'LiveCheckFiring', name: 'Live check firing', severity: 'critical', detail: 'Raised on purpose by the Patchboard live check', instance: undefined };
const DOWN = { id: 'LiveCheckTargetDown|gone.invalid:9100|gone', name: 'Target gone.invalid:9100 is down', severity: 'warn', detail: undefined, instance: 'gone.invalid:9100' };

export async function check(target, { until, withSettings }) {
  const { prometheusAdapter } = await import('../../server/adapters/monitoring.ts');
  const read = (url = `${target.url}/`) => withSettings({ PROMETHEUS_URL: url }, () => prometheusAdapter().fetch());
  const sorted = (data) => [...data.alerts].sort((a, b) => a.id.localeCompare(b.id));
  const api = async (path, init) => {
    const res = await fetch(`${target.url}${path}`, { ...init, signal: AbortSignal.timeout(10_000) });
    const text = await res.text();
    assert(res.ok, `${init?.method ?? 'GET'} ${path} answered ${res.status}: ${text.slice(0, 200)}`);
    return JSON.parse(text);
  };
  /** Both alerts, exactly, each raised in the last ten minutes. */
  const assertAlerts = (data, expected) => {
    const now = Date.now();
    assert.equal(data.webUrl, target.url);
    assert.deepEqual(sorted(data).map(({ since, ...rest }) => rest), expected);
    for (const a of data.alerts) assert(a.since > now - 10 * 60_000 && a.since <= now + 5000, `${a.id} raised at ${a.since}, not in the last ten minutes`);
  };

  // The first scrape of the missing target and the first rule run take a few seconds.
  await until(async () => (await read()).alerts.length === 2, 'two firing alerts', 90);
  assertAlerts(await read(), [FIRING, DOWN]);

  const dead = await read(DEAD).then(() => null, (err) => err);
  assert.equal(dead?.message, 'Unreachable (ECONNREFUSED)');

  if (!target.alertmanager) {
    // Prometheus itself still lists the pending alert; only the adapter drops it.
    const all = (await api('/api/v1/alerts')).data.alerts;
    assert.deepEqual(all.map((a) => `${a.labels.alertname} ${a.state}`).sort(), ['LiveCheckFiring firing', 'LiveCheckPending pending', 'LiveCheckTargetDown firing']);
    const { version } = (await api('/api/v1/status/buildinfo')).data;
    return `2 firing alerts read exactly, the pending one left out (it reports ${version})`;
  }

  // Silence one alert: Alertmanager still lists it, as suppressed, and it has to drop out.
  await api('/api/v2/silences', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      matchers: [{ name: 'alertname', value: 'LiveCheckTargetDown', isRegex: false, isEqual: true }],
      startsAt: new Date().toISOString(),
      endsAt: new Date(Date.now() + 3_600_000).toISOString(),
      createdBy: 'patchboard-live-check',
      comment: 'The live check silences one alert on purpose',
    }),
  });
  await until(async () => (await read()).alerts.length === 1, 'the silenced alert dropping out', 60);
  assertAlerts(await read(), [FIRING]);
  const listed = await api('/api/v2/alerts');
  assert.deepEqual(listed.map((a) => `${a.labels.alertname} ${a.status.state}`).sort(), ['LiveCheckFiring active', 'LiveCheckTargetDown suppressed']);
  const { versionInfo } = await api('/api/v2/status');
  return `2 active alerts read exactly, then 1 after a silence (it reports ${versionInfo.version})`;
}
