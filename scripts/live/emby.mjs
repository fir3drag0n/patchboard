// Emby for scripts/check-live.mjs: a server set up through its first-run
// wizard, one generated film, and the adapter has to list it as new, count
// it, show it playing and then show it as watched.
import assert from 'node:assert/strict';

export const targets = [
  { name: 'Emby 4.7.14', url: 'http://127.0.0.1:38232', service: 'old' },
  { name: 'Emby latest', url: 'http://127.0.0.1:38233', service: 'latest' },
];

const PASSWORD = 'patchboard-live-check';
const FILM = 'Patchboard Live Check';

export async function ready(target) {
  const res = await fetch(`${target.url}/System/Info/Public`, { signal: AbortSignal.timeout(4000) });
  return res.ok;
}

export async function check(target, { until, withSettings, exec }) {
  const { mediaServerAdapter } = await import('../../server/adapters/mediaserver.ts');
  let token = '';
  const api = async (method, path, body) => {
    const res = await fetch(`${target.url}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        // Emby wants to know which app and device is talking before it signs anyone in.
        'X-Emby-Authorization': 'Emby Client="Live check", Device="Live check player", DeviceId="patchboard-live-check", Version="1"',
        ...(token ? { 'X-Emby-Token': token } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    assert(res.ok, `${method} ${path} answered ${res.status}: ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : null;
  };
  // A new adapter each time, as after a restart: one adapter keeps the library for minutes.
  const read = (key, user) => withSettings({ EMBY_URL: target.url, EMBY_KEY: key, ...(user ? { EMBY_USER: user } : {}) }, () => mediaServerAdapter('emby').fetch());

  // The first-run wizard, as the browser would walk it.
  await api('POST', '/Startup/Configuration', { UICulture: 'en-us', MetadataCountryCode: 'US', PreferredMetadataLanguage: 'en' });
  await api('GET', '/Startup/User');
  await api('POST', '/Startup/User', { Name: 'owner', Password: PASSWORD });
  await api('POST', '/Startup/Complete');
  const session = await api('POST', '/Users/AuthenticateByName', { Username: 'owner', Pw: PASSWORD });
  token = session.AccessToken;
  const uid = session.User.Id;

  // An API key, made the way Settings, API Keys makes one.
  await api('POST', '/Auth/Keys?App=patchboard-live-check');
  const key = (await api('GET', '/Auth/Keys')).Items.find((k) => k.AppName === 'patchboard-live-check').AccessToken;

  const empty = { streams: [], recent: [], nextUp: [], itemPath: '/web/index.html#!/item?id=', watched: [], library: { movies: 0, shows: 0, episodes: 0 } };
  assert.deepEqual(await read(key), empty);

  // The image ships ffmpeg, so the film is made where it is needed. No
  // metadata or image fetchers: nothing here should ask the internet about it.
  const folder = `/media/films/${FILM} (2020)`;
  exec(target.service, '/bin/sh', '-c', `mkdir -p "${folder}" && /bin/ffmpeg -loglevel error -y -f lavfi -i testsrc=duration=3:size=320x240:rate=10 -pix_fmt yuv420p "${folder}/${FILM} (2020).mp4" && chmod -R a+rX /media`);
  await api('POST', `/Library/VirtualFolders?name=Films&collectionType=movies&refreshLibrary=true&paths=${encodeURIComponent('/media/films')}`, {
    LibraryOptions: { PathInfos: [{ Path: '/media/films' }], EnableRealtimeMonitor: false, TypeOptions: [{ Type: 'Movie', MetadataFetchers: [], ImageFetchers: [] }] },
  });
  const films = async () => (await api('GET', `/Users/${uid}/Items?Recursive=true&IncludeItemTypes=Movie&Fields=DateCreated,ProductionYear`)).Items;
  await until(async () => (await films()).length === 1 && (await films())[0].RunTimeTicks > 0, 'Emby scanning the film', 120);
  const [film] = await films();
  assert.equal(film.Name, FILM);

  const card = { id: film.Id, type: 'movie', title: FILM, subtitle: '2020', addedAt: Date.parse(film.DateCreated), thumb: `/api/img/emby?id=${film.Id}` };
  assert.deepEqual(await read(key), { ...empty, recent: [card], library: { movies: 1, shows: 0, episodes: 0 } });
  // Named or not, the only user is the one whose library this is.
  assert.deepEqual(await read(key, 'OWNER'), { ...empty, recent: [card], library: { movies: 1, shows: 0, episodes: 0 } });
  await assert.rejects(read(key, 'nobody'), /No user named nobody/);

  // "Playing, one second in": what a player reports when playback starts.
  // Newer servers refuse the report without the play session they handed out.
  const info = await api('POST', `/Items/${film.Id}/PlaybackInfo?UserId=${uid}`, {});
  const playback = { ItemId: film.Id, MediaSourceId: info.MediaSources[0].Id, PlaySessionId: info.PlaySessionId };
  await api('POST', '/Sessions/Playing', { ...playback, PositionTicks: 10_000_000, IsPaused: false, CanSeek: true, PlayMethod: 'DirectPlay' });
  const playing = (await read(key)).streams;
  assert.equal(playing.length, 1, `one stream, and the adapter read ${JSON.stringify(playing)}`);
  const { session: sessionId, ...stream } = playing[0];
  assert.equal(typeof sessionId, 'string');
  assert.deepEqual(stream, {
    itemId: film.Id, user: 'owner', title: FILM, subtitle: undefined,
    progress: Math.round((10_000_000 / film.RunTimeTicks) * 100), positionSec: 1, durationSec: film.RunTimeTicks / 10_000_000,
    state: 'playing', transcode: false, thumb: card.thumb, device: 'Live check player',
  });
  assert(stream.durationSec > 2 && stream.durationSec < 4, `a three-second film reads as ${stream.durationSec}s`);

  // Played to the end and stopped, as a player reports it: nobody is watching,
  // and the film is in the watched list with the time Emby recorded.
  await api('POST', '/Sessions/Playing/Progress', { ...playback, PositionTicks: film.RunTimeTicks - 1_000_000, IsPaused: false, CanSeek: true, PlayMethod: 'DirectPlay', EventName: 'timeupdate' });
  await api('POST', '/Sessions/Playing/Stopped', { ...playback, PositionTicks: film.RunTimeTicks });
  const seen = () => api('GET', `/Users/${uid}/Items/${film.Id}`);
  await until(async () => Boolean((await seen()).UserData?.LastPlayedDate), 'Emby recording the play', 30);
  const after = await read(key);
  assert.deepEqual(after.streams, [], `no stream, and the adapter read ${JSON.stringify(after.streams)}`);
  assert.equal(after.watched.length, 1, `one play, and the adapter read ${JSON.stringify(after.watched)}`);
  assert.deepEqual(after.watched[0], { title: FILM, subtitle: '2020', itemId: film.Id, thumb: card.thumb, user: 'owner', at: Date.parse((await seen()).UserData.LastPlayedDate) });
  assert(Math.abs(after.watched[0].at - Date.now()) < 120_000, `the film was watched just now, and the adapter read ${after.watched[0].at}`);

  await assert.rejects(read('not-the-key'), (err) => {
    assert.match(err.message, /^HTTP 401\b/);
    assert(!err.message.includes('127.0.0.1'), `the error names the address: ${err.message}`);
    return true;
  });

  const { Version } = await api('GET', '/System/Info/Public');
  return `${after.library.movies} film, ${after.recent.length} new, ${after.watched.length} watched, a stream seen and gone (it reports ${Version})`;
}
