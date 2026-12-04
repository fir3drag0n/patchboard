// NZBGet for scripts/check-live.mjs: the last original release and the
// current fork, two paused jobs each, and the adapter has to report the
// queue the way NZBGet itself does.
import assert from 'node:assert/strict';

export const targets = [
  { name: 'NZBGet 21.1', url: 'http://127.0.0.1:38215' },
  { name: 'NZBGet latest', url: 'http://127.0.0.1:38216' },
];

const USER = 'patchboard';
const PASS = 'patchboard-live-check';
const auth = { Authorization: `Basic ${Buffer.from(`${USER}:${PASS}`).toString('base64')}` };
const MB = 1_048_576;

/** Up once the RPC tells its version to the check's own user. */
export async function ready(target) {
  const res = await fetch(`${target.url}/jsonrpc`, { method: 'POST', headers: auth, body: JSON.stringify({ method: 'version', params: [] }), signal: AbortSignal.timeout(4000) });
  return res.ok;
}

/** A job of one 20 MB file in five articles that exist on no server. */
const nzb = (name) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE nzb PUBLIC "-//newzBin//DTD NZB 1.1//EN" "http://www.newzbin.com/DTD/nzb/nzb-1.1.dtd">
<nzb xmlns="http://www.newzbin.com/DTD/2003/nzb">
  <file poster="live-check@patchboard.invalid" date="1700000000" subject="${name} [1/1] - &quot;${name}.bin&quot; yEnc (1/5)">
    <groups><group>alt.binaries.test</group></groups>
    <segments>${[1, 2, 3, 4, 5].map((n) => `<segment bytes="${4 * MB}" number="${n}">${name}.${n}@patchboard.invalid</segment>`).join('')}</segments>
  </file>
</nzb>
`;

export async function check(target, { until, withSettings }) {
  const { nzbgetClient } = await import('../../server/adapters/downloads.ts');
  const settings = { NZBGET_URL: target.url, NZBGET_USERNAME: USER, NZBGET_PASSWORD: PASS };
  const { adapter, control, manage } = await withSettings(settings, async () => nzbgetClient());

  // The check's own line to NZBGet, apart from the adapter's.
  const rpc = async (method, params = []) => {
    const res = await fetch(`${target.url}/jsonrpc`, { method: 'POST', headers: auth, body: JSON.stringify({ method, params }), signal: AbortSignal.timeout(20_000) });
    const text = await res.text();
    assert(res.ok, `${method} answered ${res.status}: ${text.slice(0, 200)}`);
    const body = JSON.parse(text);
    assert(!body.error, `${method}: ${text.slice(0, 200)}`);
    return body.result;
  };

  const empty = { kind: 'usenet', down: 0, up: 0, downloading: 0, seeding: 0, stalled: 0, errored: [], paused: false, active: [] };
  assert.deepEqual(await adapter.fetch(), empty);

  // Added paused, so NZBGet never goes looking for the stock settings' news server.
  const names = ['patchboard-live-check-1', 'patchboard-live-check-2'];
  const ids = [];
  for (const name of names) {
    const id = await rpc('append', [`${name}.nzb`, Buffer.from(nzb(name)).toString('base64'), '', 0, false, true, '', 0, 'SCORE', []]);
    assert(id > 0, `NZBGet did not take ${name}.nzb`);
    ids.push(id);
  }
  const groups = () => rpc('listgroups', [0]);
  await until(async () => (await groups()).length === 2 && (await groups()).every((g) => g.Status === 'PAUSED'), 'two paused jobs in the queue', 60);

  // The tile counts what is in the queue, in queue order.
  const counts = await adapter.fetch();
  assert.deepEqual(counts, { ...empty, downloading: 2, active: names.map((name) => ({ name, progress: 0, speed: 0, etaSec: -1 })) });

  const listed = (await manage.list()).entries;
  assert.deepEqual(
    listed,
    names.map((name, i) => ({ id: String(ids[i]), name, state: 'paused', progress: 0, size: 20 * MB, done: 0, down: 0, up: 0, etaSec: -1, category: undefined })),
  );

  // Pause everything is NZBGet's own download pause, and the tile reports it.
  await control('pause');
  await until(async () => (await rpc('status')).DownloadPaused === true, 'NZBGet paused', 30);
  assert.equal((await adapter.fetch()).paused, true);

  // A file added through Patchboard arrives, and removing it takes it away.
  // It waits behind the pause, so it cannot go looking for a news server.
  await manage.add({ file: { name: 'patchboard-live-check-3.nzb', data: Buffer.from(nzb('patchboard-live-check-3')) } });
  let added;
  await until(async () => (added = (await manage.list()).entries.find((e) => e.name === 'patchboard-live-check-3')), 'the third job listed', 30);
  assert.equal(added.state, 'paused');
  assert.equal(added.size, 20 * MB);

  // One job paused on its own through Patchboard, which is how the adapter's
  // editqueue call meets both the old and the new argument order.
  await manage.act(added, 'pause');
  await until(async () => (await groups()).find((g) => g.NZBID === Number(added.id))?.Status === 'PAUSED', 'the third job paused', 30);
  await manage.act(added, 'remove');
  await until(async () => (await groups()).length === 2, 'the third job removed', 30);
  assert.equal((await manage.list()).entries.length, 2, 'the removed job is still listed');

  await control('resume');
  await until(async () => (await rpc('status')).DownloadPaused === false, 'NZBGet resumed', 30);
  assert.equal((await adapter.fetch()).paused, false);

  const version = await rpc('version');
  const wrong = await withSettings({ ...settings, NZBGET_PASSWORD: 'not-the-password' }, async () => nzbgetClient());
  await assert.rejects(wrong.adapter.fetch(), (err) => /^HTTP 401\b/.test(err.message) && !err.message.includes('127.0.0.1'));

  // Right after a refused password, the next request to the current NZBGet
  // failed once here with a dropped connection. The right password has to
  // work again soon after.
  await until(async () => (await adapter.fetch()).downloading === 2, 'the right password working again', 30);

  return `${counts.downloading} jobs in the queue, both paused (it reports ${version})`;
}
