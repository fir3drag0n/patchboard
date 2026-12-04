// Portainer for scripts/check-live.mjs: two releases, each with one Docker
// environment whose containers the check knows by heart, and one that is down.
import assert from 'node:assert/strict';

export const targets = [
  { name: 'Portainer 2.19.5', url: 'http://127.0.0.1:38261', spare: 2376 },
  { name: 'Portainer latest', url: 'http://127.0.0.1:38260', spare: 2377 },
];

// A throwaway: Portainer wants twelve characters before it makes an admin.
const PASSWORD = 'patchboard-live-check';

export async function ready(target) {
  const res = await fetch(`${target.url}/api/system/status`, { signal: AbortSignal.timeout(4000) });
  return res.ok;
}

export async function check(target, { until, withSettings, exec }) {
  const { portainerAdapter } = await import('../../server/adapters/portainer.ts');
  let jwt = '';
  const api = async (path, init = {}) => {
    const res = await fetch(`${target.url}/api${path}`, { ...init, headers: { ...(jwt ? { Authorization: `Bearer ${jwt}` } : {}), ...init.headers }, signal: AbortSignal.timeout(30_000) });
    const text = await res.text();
    assert(res.ok, `${init.method ?? 'GET'} ${path} answered ${res.status}: ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : null;
  };
  const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const form = (fields) => {
    const body = new FormData();
    for (const [k, v] of Object.entries(fields)) body.set(k, v);
    return { method: 'POST', body };
  };
  const read = (key) => withSettings({ PORTAINER_URL: target.url, PORTAINER_KEY: key }, () => portainerAdapter().fetch());

  // The setup token is the one portainer.yml sets; releases before 2.39 ignore the header.
  const admin = await api('/users/admin/init', { ...json('POST', { Username: 'admin', Password: PASSWORD }), headers: { 'Content-Type': 'application/json', 'X-Setup-Token': 'patchboard-live-check' } });
  jwt = (await api('/auth', json('POST', { Username: 'admin', Password: PASSWORD }))).jwt;
  const key = (await api(`/users/${admin.Id}/tokens`, json('POST', { description: 'patchboard-live-check', password: PASSWORD }))).rawAPIKey;

  // A new install manages nothing yet.
  assert.deepEqual(await read(key), { envs: [], webUrl: target.url });

  // EndpointCreationType 1 is plain Docker; the address is the stand-in in portainer.yml.
  const env = await api('/endpoints', form({ Name: 'live-check', EndpointCreationType: '1', URL: 'tcp://docker:2375' }));
  await api(`/endpoints/${env.Id}/snapshot`, { method: 'POST' });
  await until(async () => (await read(key)).envs[0]?.running === 3, 'Portainer snapshot of the stand-in Docker host', 60);
  const before = Date.now();
  const up = (await read(key)).envs;
  assert.equal(up.length, 1);
  const { snapshotAt, ...counts } = up[0];
  assert.deepEqual(counts, { id: env.Id, name: 'live-check', up: true, running: 3, stopped: 2, unhealthy: 1, stacks: 2, docker: '27.5.1' });
  assert(snapshotAt > before - 120_000 && snapshotAt <= before + 5000, `the snapshot time ${snapshotAt} is not within two minutes of now`);

  // A second environment on the stand-in's spare port, which then stops
  // answering: Portainer marks it down at its next snapshot. Down sorts first.
  const gone = await api('/endpoints', form({ Name: 'gone', EndpointCreationType: '1', URL: `tcp://docker:${target.spare}` }));
  exec('docker', 'python', '-c', `import urllib.request; urllib.request.urlopen("http://127.0.0.1:${target.spare}/die")`);
  await until(
    async () => {
      await api(`/endpoints/${gone.Id}/snapshot`, { method: 'POST' }).catch(() => {});
      const { envs } = await read(key);
      return envs.some((e) => e.id === gone.Id && !e.up);
    },
    'Portainer marking the unreachable environment down',
    90,
  );
  // A down environment keeps the counts of its last snapshot, so only its state is asserted.
  const { envs: both } = await read(key);
  assert.deepEqual(both.map((e) => [e.name, e.up]), [['gone', false], ['live-check', true]]);

  const wrong = await read('ptr_not-a-key').then(() => null, (err) => err);
  assert(wrong, 'a wrong access token was accepted');
  assert.match(wrong.message, /^HTTP 401\b/);
  assert(!wrong.message.includes('127.0.0.1'), `the error names the address: ${wrong.message}`);

  const { Version } = await api('/system/version').then((v) => ({ Version: v.ServerVersion ?? v.Version }), () => ({}));
  return `2 environments, 1 down; live-check has ${counts.running} running, ${counts.stopped} stopped, ${counts.unhealthy} unhealthy, ${counts.stacks} stacks (it reports ${Version ?? 'no version'})`;
}
