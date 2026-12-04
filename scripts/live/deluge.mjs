// Deluge for scripts/check-live.mjs: two releases, two paused torrents each,
// then one started, and the adapter has to report them the way Deluge's own
// Web UI does. The adapter also has to connect the Web UI to its daemon,
// which a fresh install has not done yet.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

export const targets = [
  { name: 'Deluge 2.0.5', url: 'http://127.0.0.1:38205' },
  { name: 'Deluge latest', url: 'http://127.0.0.1:38206' },
];

const PASSWORD = 'patchboard-live-check';

/** Up once the Web UI answers its JSON RPC at all. */
export async function ready(target) {
  const res = await fetch(`${target.url}/json`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method: 'auth.check_session', params: [], id: 1 }), signal: AbortSignal.timeout(4000) });
  return res.ok;
}

const bencode = (v) =>
  Buffer.isBuffer(v) ? Buffer.concat([Buffer.from(`${v.length}:`), v])
  : typeof v === 'string' ? bencode(Buffer.from(v))
  : typeof v === 'number' ? Buffer.from(`i${v}e`)
  : Buffer.concat([Buffer.from('d'), ...Object.keys(v).sort().flatMap((k) => [bencode(k), bencode(v[k])]), Buffer.from('e')]);

/** A one-file torrent with no tracker: nobody has the data, so nothing can arrive. */
function torrent(name, length) {
  const data = Buffer.alloc(length, name);
  const info = { length, name, 'piece length': 16384, pieces: Buffer.concat(Array.from({ length: Math.ceil(length / 16384) }, (_, i) => createHash('sha1').update(data.subarray(i * 16384, (i + 1) * 16384)).digest())) };
  return { name, length, hash: createHash('sha1').update(bencode(info)).digest('hex'), file: bencode({ 'created by': 'patchboard live check', info }) };
}

export async function check(target, { until, withSettings }) {
  const { delugeClient } = await import('../../server/adapters/downloads.ts');
  const settings = { DELUGE_URL: target.url, DELUGE_PASSWORD: PASSWORD };

  // The check's own session with the Web UI, apart from the adapter's.
  let cookie = '';
  let id = 0;
  const call = async (method, params = []) => {
    const res = await fetch(`${target.url}/json`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ method, params, id: ++id }), signal: AbortSignal.timeout(20_000) });
    const text = await res.text();
    assert(res.ok, `${method} answered ${res.status}: ${text.slice(0, 200)}`);
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const body = JSON.parse(text);
    assert.equal(body.error, null, `${method}: ${text.slice(0, 200)}`);
    return body.result;
  };

  assert.equal(await call('auth.login', ['deluge']), true, 'the stock password was refused');
  assert.equal(await call('auth.change_password', ['deluge', PASSWORD]), true, 'Deluge did not take the new password');

  // The Web UI is not connected to its daemon yet: the adapter connects it.
  // The daemon may still be starting, so this waits for the first good read.
  assert.equal(await call('web.connected'), false);
  const { adapter, control, manage } = await withSettings(settings, async () => delugeClient());
  const empty = { kind: 'torrent', down: 0, up: 0, downloading: 0, seeding: 0, stalled: 0, errored: [], paused: false, active: [] };
  let first;
  await until(async () => (first = await adapter.fetch()), 'the adapter reading an empty Deluge', 90);
  assert.deepEqual(first, empty);
  assert.equal(await call('web.connected'), true);

  // Nothing here may reach the outside world, even once a torrent starts.
  await call('core.set_config', [{ dht: false, lsd: false, utpex: false, upnp: false, natpmp: false }]);

  // The image points Deluge at /downloads a few seconds after the daemon is
  // up. A torrent added before that lands in a folder Deluge cannot write.
  await until(async () => (await call('core.get_config_value', ['download_location'])) === '/downloads', 'the image setting the download folder', 60);

  const one = torrent('patchboard-live-check-1.bin', 40_000);
  const two = torrent('patchboard-live-check-2.bin', 70_000);
  for (const t of [one, two]) assert.equal(await call('core.add_torrent_file', [`${t.name}.torrent`, t.file.toString('base64'), { add_paused: true }]), t.hash);
  // Asked the way the adapter asks: the Web UI answers from a copy a couple of
  // seconds old, so the daemon's own answer would run ahead of it.
  const state = async (hash) => (await call('web.update_ui', [['state'], {}])).torrents?.[hash]?.state;
  await until(async () => (await state(one.hash)) === 'Paused' && (await state(two.hash)) === 'Paused', 'both torrents paused', 60);

  // Paused torrents are not downloading, and the session itself is not paused.
  assert.deepEqual(await adapter.fetch(), empty);

  const byName = (a, b) => a.name.localeCompare(b.name);
  const listed = (await manage.list()).entries.sort(byName);
  assert.deepEqual(
    listed.map((e) => ({ id: e.id, name: e.name, state: e.state, progress: e.progress, size: e.size, done: e.done, down: e.down, up: e.up, etaSec: e.etaSec, error: e.error })),
    [one, two].map((t) => ({ id: t.hash, name: t.name, state: 'paused', progress: 0, size: t.length, done: 0, down: 0, up: 0, etaSec: -1, error: undefined })),
  );
  assert(listed.every((e) => Math.abs(e.added - Date.now()) < 10 * 60_000), 'added is not a time close to now');

  assert.deepEqual(await manage.detail(listed[0]), { files: [{ index: 0, name: one.name, size: one.length, progress: 0, priority: 'normal' }], limits: { down: 0, up: 0 } });

  // Start one. With no peers it sits at "Downloading" with no speed: stalled.
  await manage.act(listed[0], 'resume');
  await until(async () => (await state(one.hash)) === 'Downloading', 'the first torrent downloading', 60);
  const counts = await adapter.fetch();
  const [active] = counts.active;
  assert(!(active?.etaSec > 0), `an estimate of ${active?.etaSec}s for a torrent with no peers`);
  assert.deepEqual(counts, { ...empty, downloading: 1, stalled: 1, active: [{ name: one.name, progress: 0, speed: 0, etaSec: active.etaSec }] });
  assert.deepEqual((await manage.list()).entries.sort(byName).map((e) => e.state), ['stalled', 'paused']);

  // Limits go in as bytes a second and come back the same, in Deluge's KiB.
  await manage.change(listed[0], { limits: { down: 256_000, up: 0 } }, await manage.detail(listed[0]));
  assert.deepEqual((await manage.detail(listed[0])).limits, { down: 256_000, up: 0 });

  // Pause everything is Deluge's session pause, and the tile reports it.
  await control('pause');
  assert.equal((await adapter.fetch()).paused, true);
  await control('resume');
  assert.equal((await adapter.fetch()).paused, false);

  await manage.act(listed[0], 'pause');
  await until(async () => (await state(one.hash)) === 'Paused', 'the first torrent paused', 60);
  assert.deepEqual(await adapter.fetch(), empty);

  // A file added through Patchboard arrives, and removing it takes it away.
  const three = torrent('patchboard-live-check-3.bin', 20_000);
  await manage.add({ file: { name: `${three.name}.torrent`, data: three.file } });
  let added;
  await until(async () => (added = (await manage.list()).entries.find((e) => e.id === three.hash)), 'the third torrent listed', 30);
  assert.equal(added.name, three.name);
  await manage.act(added, 'delete');
  await until(async () => Object.keys((await call('web.update_ui', [['name'], {}])).torrents ?? {}).length === 2, 'the third torrent removed', 30);

  const wrong = await withSettings({ ...settings, DELUGE_PASSWORD: 'not-the-password' }, async () => delugeClient());
  await assert.rejects(wrong.adapter.fetch(), (err) => err.message === 'Deluge rejected the password' && !err.message.includes('127.0.0.1'));

  const version = await call('daemon.get_version').catch(() => call('daemon.info'));
  return `2 torrents, ${counts.downloading} downloading and stalled, then all paused (it reports ${version})`;
}
