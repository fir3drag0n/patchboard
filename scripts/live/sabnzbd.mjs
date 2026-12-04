// SABnzbd for scripts/check-live.mjs: two releases, two paused jobs each, and
// the adapter has to report the queue the way SABnzbd itself does.
import assert from 'node:assert/strict';

export const targets = [
  { name: 'SABnzbd 3.7.2', url: 'http://127.0.0.1:38210' },
  { name: 'SABnzbd latest', url: 'http://127.0.0.1:38211' },
];

const KEY = 'patchboard-live-check';
const MB = 1_048_576;

/** Up once the API tells its version, which needs no key. */
export async function ready(target) {
  const res = await fetch(`${target.url}/api?mode=version&output=json`, { signal: AbortSignal.timeout(4000) });
  return res.ok && typeof (await res.json()).version === 'string';
}

/** A job of one 20 MB file in five articles that exist on no server. SABnzbd drops an article over 8 MB. */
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
  const { sabnzbdClient } = await import('../../server/adapters/downloads.ts');
  const settings = { SABNZBD_URL: target.url, SABNZBD_KEY: KEY };
  const { adapter, control, manage } = await withSettings(settings, async () => sabnzbdClient());

  // The check's own line to SABnzbd, apart from the adapter's.
  const api = async (query, init = {}) => {
    const res = await fetch(`${target.url}/api?output=json&apikey=${KEY}&${query}`, { ...init, signal: AbortSignal.timeout(20_000) });
    const text = await res.text();
    assert(res.ok, `${query} answered ${res.status}: ${text.slice(0, 200)}`);
    const body = JSON.parse(text);
    assert.notEqual(body.status, false, `${query}: ${text.slice(0, 200)}`);
    return body;
  };

  const empty = { kind: 'usenet', down: 0, up: 0, downloading: 0, seeding: 0, stalled: 0, errored: [], paused: false, active: [] };
  assert.deepEqual(await adapter.fetch(), empty);

  // Priority -2 is SABnzbd's "paused": the job waits and fetches nothing.
  const names = ['patchboard-live-check-1', 'patchboard-live-check-2'];
  for (const name of names) {
    const form = new FormData();
    form.set('name', new Blob([nzb(name)], { type: 'application/x-nzb' }), `${name}.nzb`);
    await api('mode=addfile&priority=-2', { method: 'POST', body: form });
  }
  const slots = async () => (await api('mode=queue')).queue.slots;
  await until(async () => (await slots()).length === 2 && (await slots()).every((s) => s.status === 'Paused'), 'two paused jobs in the queue', 60);

  // The tile counts what is in the queue, in queue order.
  const counts = await adapter.fetch();
  assert.deepEqual(counts, { ...empty, downloading: 2, active: names.map((name) => ({ name, progress: 0, speed: 0, etaSec: 0 })) });

  const listed = (await manage.list()).entries;
  const ids = (await slots()).map((s) => s.nzo_id);
  assert.deepEqual(
    listed,
    names.map((name, i) => ({ id: ids[i], name, state: 'paused', progress: 0, size: 20 * MB, done: 0, down: 0, up: 0, etaSec: -1, category: undefined })),
  );

  // Pause everything is SABnzbd's own queue pause, and the tile reports it.
  await control('pause');
  assert.equal((await api('mode=queue')).queue.paused, true);
  assert.equal((await adapter.fetch()).paused, true);
  await control('resume');
  assert.equal((await api('mode=queue')).queue.paused, false);
  assert.equal((await adapter.fetch()).paused, false);

  // A file added through Patchboard arrives, and removing it takes it away.
  // Nothing can download: this SABnzbd has no news server.
  await control('pause');
  await manage.add({ file: { name: 'patchboard-live-check-3.nzb', data: Buffer.from(nzb('patchboard-live-check-3')) } });
  let added;
  await until(async () => (added = (await manage.list()).entries.find((e) => e.name === 'patchboard-live-check-3')), 'the third job listed', 30);
  assert.equal(added.state, 'paused');
  await manage.act(added, 'remove');
  await until(async () => (await slots()).length === 2, 'the third job removed', 30);

  // One job paused and resumed on its own, through Patchboard.
  await manage.act(listed[0], 'resume');
  await until(async () => (await slots())[0].status !== 'Paused', 'the first job resumed', 30);
  await manage.act(listed[0], 'pause');
  await until(async () => (await slots())[0].status === 'Paused', 'the first job paused again', 30);
  await control('resume');

  const wrong = await withSettings({ ...settings, SABNZBD_KEY: 'not-the-key' }, async () => sabnzbdClient());
  await assert.rejects(wrong.adapter.fetch(), (err) => {
    assert(!err.message.includes('127.0.0.1') && !err.message.includes('not-the-key'), `the error carries the address or the key: ${err.message}`);
    assert.match(err.message, /key|HTTP 40[13]/i, `a wrong key should say so, not: ${err.message}`);
    return true;
  });

  const { version } = await api('mode=version');
  return `${counts.downloading} jobs in the queue, both paused (it reports ${version})`;
}
