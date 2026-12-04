// Transmission for scripts/check-live.mjs: two releases, two stopped torrents
// each, then one started, and the adapter has to report them the way
// Transmission itself does.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

export const targets = [
  { name: 'Transmission 3.00', url: 'http://127.0.0.1:38200' },
  { name: 'Transmission latest', url: 'http://127.0.0.1:38201' },
];

const USER = 'patchboard';
const PASS = 'patchboard-live-check';
const auth = { Authorization: `Basic ${Buffer.from(`${USER}:${PASS}`).toString('base64')}` };

/** Up once the RPC answers at all: 409 without a session id is an answer. */
export async function ready(target) {
  const res = await fetch(`${target.url}/transmission/rpc`, { method: 'POST', headers: auth, signal: AbortSignal.timeout(4000) });
  return res.status === 409 || res.ok;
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
  const { transmissionClient } = await import('../../server/adapters/downloads.ts');
  const settings = { TRANSMISSION_URL: target.url, TRANSMISSION_USERNAME: USER, TRANSMISSION_PASSWORD: PASS };
  const client = () => withSettings(settings, async () => transmissionClient());

  // The check's own line to Transmission, apart from the adapter's.
  let session = '';
  const rpc = async (method, args = {}) => {
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(`${target.url}/transmission/rpc`, { method: 'POST', headers: { ...auth, 'X-Transmission-Session-Id': session }, body: JSON.stringify({ method, arguments: args }), signal: AbortSignal.timeout(20_000) });
      if (res.status === 409 && attempt === 0) {
        session = res.headers.get('x-transmission-session-id') ?? '';
        continue;
      }
      const text = await res.text();
      assert(res.ok, `${method} answered ${res.status}: ${text.slice(0, 200)}`);
      const body = JSON.parse(text);
      assert.equal(body.result, 'success', `${method}: ${text.slice(0, 200)}`);
      return body.arguments;
    }
  };

  // Nothing here may reach the outside world, even once a torrent starts.
  await rpc('session-set', { 'dht-enabled': false, 'pex-enabled': false, 'lpd-enabled': false, 'port-forwarding-enabled': false });

  const empty = { kind: 'torrent', down: 0, up: 0, downloading: 0, seeding: 0, stalled: 0, errored: [], paused: false, active: [] };
  assert.deepEqual(await (await client()).adapter.fetch(), empty);

  const one = torrent('patchboard-live-check-1.bin', 40_000);
  const two = torrent('patchboard-live-check-2.bin', 70_000);
  for (const t of [one, two]) await rpc('torrent-add', { metainfo: t.file.toString('base64'), paused: true });
  // 3.00 looks a new torrent over before it settles as stopped.
  await until(async () => (await rpc('torrent-get', { fields: ['status'] })).torrents.every((t) => t.status === 0), 'both torrents stopped', 60);

  // Everything stopped: the tile says paused and counts nothing as downloading.
  const { adapter, manage } = await client();
  assert.deepEqual(await adapter.fetch(), { ...empty, paused: true });

  const byName = (a, b) => a.name.localeCompare(b.name);
  const listed = (await manage.list()).entries.sort(byName);
  assert.deepEqual(
    listed.map((e) => ({ id: e.id, name: e.name, state: e.state, progress: e.progress, size: e.size, done: e.done, down: e.down, up: e.up, etaSec: e.etaSec, error: e.error })),
    [one, two].map((t) => ({ id: t.hash, name: t.name, state: 'paused', progress: 0, size: t.length, done: 0, down: 0, up: 0, etaSec: -1, error: undefined })),
  );
  assert(listed.every((e) => Math.abs(e.added - Date.now()) < 10 * 60_000), 'added is not a time close to now');

  assert.deepEqual(await manage.detail(listed[0]), { files: [{ index: 0, name: one.name, size: one.length, progress: 0, priority: 'normal' }], limits: { down: 0, up: 0 } });

  // Start one. With no peers it sits at "downloading" with no speed: stalled.
  await manage.act(listed[0], 'resume');
  await until(async () => (await rpc('torrent-get', { ids: [one.hash], fields: ['status'] })).torrents[0].status === 4, 'the first torrent downloading', 60);
  const counts = await adapter.fetch();
  // Transmission says -1 for "no estimate" and -2 for "unknown": the board shows neither.
  const [active] = counts.active;
  assert(active?.etaSec < 0, `an estimate of ${active?.etaSec}s for a torrent with no peers`);
  assert.deepEqual(counts, { ...empty, downloading: 1, stalled: 1, active: [{ name: one.name, progress: 0, speed: 0, etaSec: active.etaSec }] });
  assert.deepEqual((await manage.list()).entries.sort(byName).map((e) => e.state), ['stalled', 'paused']);

  // Limits go in as bytes a second and come back the same.
  await manage.change(listed[0], { limits: { down: 250_000, up: 0 } });
  assert.deepEqual((await manage.detail(listed[0])).limits, { down: 250_000, up: 0 });

  await manage.act(listed[0], 'pause');
  await until(async () => (await rpc('torrent-get', { ids: [one.hash], fields: ['status'] })).torrents[0].status === 0, 'the first torrent stopped', 60);
  assert.deepEqual(await adapter.fetch(), { ...empty, paused: true });

  // A file added through Patchboard arrives, and removing it takes it away.
  const three = torrent('patchboard-live-check-3.bin', 20_000);
  await manage.add({ file: { name: `${three.name}.torrent`, data: three.file } });
  const added = (await manage.list()).entries.find((e) => e.id === three.hash);
  assert.equal(added?.name, three.name);
  await manage.act(added, 'delete');
  await until(async () => (await rpc('torrent-get', { fields: ['name'] })).torrents.length === 2, 'the third torrent removed', 30);

  const wrong = await withSettings({ ...settings, TRANSMISSION_PASSWORD: 'not-the-password' }, async () => transmissionClient());
  await assert.rejects(wrong.adapter.fetch(), (err) => /^HTTP 401\b/.test(err.message) && !err.message.includes('127.0.0.1'));

  const about = await rpc('session-get');
  return `2 torrents, ${counts.downloading} downloading and stalled, then all stopped (it reports ${about.version}, RPC ${about['rpc-version']})`;
}
