// Uptime Kuma for scripts/check-live.mjs: the last 1.x release and the latest.
// Kuma has no REST API for setup, so the check speaks its socket.io protocol
// to create the admin, two monitors with a known fate and a status page.
import assert from 'node:assert/strict';

export const targets = [
  // Kuma 1 never answers a request for a status page it does not have, so a
  // wrong slug reads as a timeout there. Version 2 answers 404.
  { name: 'Uptime Kuma 1.23.16', url: 'http://127.0.0.1:38247', missing: /^Timed out after 8s$/ },
  { name: 'Uptime Kuma 2 latest', url: 'http://127.0.0.1:38246', v2: true, missing: /^HTTP 404\b/ },
];

const PASSWORD = 'patchboard-live-check';
const SLUG = 'live';

/** Up once Kuma serves its sign-in page data, which it does only after its database is ready. */
export async function ready(target) {
  const res = await fetch(`${target.url}/api/entry-page`, { signal: AbortSignal.timeout(4000) });
  return res.ok;
}

/**
 * Just enough socket.io for Kuma: `emit(event, ...args)` resolves with what
 * Kuma calls back with. Node's own WebSocket, so there is nothing to install.
 */
async function connect(url) {
  const ws = new WebSocket(`${url.replace(/^http/, 'ws')}/socket.io/?EIO=4&transport=websocket`);
  const waiting = new Map();
  let next = 0;
  const open = new Promise((resolve, reject) => {
    ws.addEventListener('error', () => reject(new Error('The socket to Uptime Kuma failed')));
    setTimeout(() => reject(new Error('Uptime Kuma never asked to be set up')), 20_000).unref();
    ws.addEventListener('message', ({ data }) => {
      const text = String(data);
      // Engine.io: 0 opens, 2 is a ping that wants a 3. Socket.io rides on 4.
      if (text[0] === '0') ws.send('40');
      else if (text === '2') ws.send('3');
      // A fresh Kuma says "setup" once it listens for events on this socket.
      // Version 2 drops anything sent before that.
      else if (text === '42["setup"]') resolve();
      else if (text.startsWith('43')) {
        const [, id, body] = /^43(\d+)(.*)$/s.exec(text);
        waiting.get(Number(id))?.(JSON.parse(body)[0]);
        waiting.delete(Number(id));
      }
    });
  });
  await open;
  return {
    emit: (event, ...args) =>
      new Promise((resolve, reject) => {
        const id = next++;
        const timer = setTimeout(() => reject(new Error(`Uptime Kuma never answered ${event}`)), 20_000);
        waiting.set(id, (answer) => {
          clearTimeout(timer);
          if (answer?.ok === false) reject(new Error(`Uptime Kuma refused ${event}: ${answer.msg}`));
          else resolve(answer);
        });
        ws.send(`42${id}${JSON.stringify([event, ...args])}`);
      }),
    close: () => ws.close(),
  };
}

const monitor = (name, url, v2) => ({
  type: 'http',
  name,
  url,
  method: 'GET',
  interval: 20,
  retryInterval: 20,
  resendInterval: 0,
  maxretries: 0,
  timeout: 10,
  notificationIDList: {},
  ignoreTls: false,
  upsideDown: false,
  expiryNotification: false,
  maxredirects: 10,
  accepted_statuscodes: ['200-299'],
  dns_resolve_type: 'A',
  dns_resolve_server: '1.1.1.1',
  // Version 2 will not save a monitor without these; version 1 has no place for them.
  ...(v2 ? { conditions: [], kafkaProducerBrokers: [], kafkaProducerSaslOptions: { mechanism: 'None' }, rabbitmqNodes: [] } : {}),
});

export async function check(target, { until, withSettings }) {
  const { uptimeKumaAdapter } = await import('../../server/adapters/uptimekuma.ts');
  const read = (slug = SLUG) => withSettings({ UPTIME_KUMA_URL: target.url, UPTIME_KUMA_SLUG: slug }, () => uptimeKumaAdapter().fetch());

  const kuma = await connect(target.url);
  let ids;
  try {
    await kuma.emit('setup', 'admin', PASSWORD);
    await kuma.emit('login', { username: 'admin', password: PASSWORD, token: '' });
    const up = await kuma.emit('add', monitor('Web', 'http://web/', target.v2));
    const down = await kuma.emit('add', monitor('Nothing listening', 'http://web:81/', target.v2));
    ids = [up.monitorID, down.monitorID];
    await kuma.emit('addStatusPage', 'Live check', SLUG);
    await kuma.emit(
      'saveStatusPage',
      SLUG,
      { slug: SLUG, title: 'Live check', description: '', theme: 'light', published: true, showTags: false, domainNameList: [], customCSS: '', footerText: null, showPoweredBy: true, icon: '/icon.svg', analyticsType: null },
      '/icon.svg',
      [{ name: 'Throwaway', monitorList: [{ id: ids[0] }, { id: ids[1] }] }],
    );
  } finally {
    kuma.close();
  }

  // Each monitor beats as soon as it is added, then every 20 seconds: two
  // beats, so a streak has a start that is not also its end.
  const beats = async () => Object.values((await (await fetch(`${target.url}/api/status-page/heartbeat/${SLUG}`)).json()).heartbeatList);
  await until(async () => (await beats()).length === 2 && (await beats()).every((list) => list.length >= 2), 'two beats for each monitor', 90);

  const started = Date.now();
  const { link, monitors } = await read();
  assert.equal(link, `${target.url}/status/${SLUG}`);
  assert.deepEqual(monitors.map((m) => [m.id, m.name, m.group, m.status, m.uptime24, m.msg]), [
    [ids[0], 'Web', 'Throwaway', 'up', 100, undefined],
    // A status page blanks each beat's message, so a down monitor has none.
    [ids[1], 'Nothing listening', 'Throwaway', 'down', 0, undefined],
  ]);
  const [up, down] = monitors;
  assert(up.ping >= 0 && up.ping < 5000, `Web took ${up.ping} ms`);
  assert.equal(down.ping, undefined);
  for (const m of monitors) {
    assert(m.beats.length >= 2 && m.beats.length <= 30, `${m.name} has ${m.beats.length} beats`);
    assert(m.beats.every((b) => b === m.status), `${m.name} is ${m.status} with beats ${m.beats}`);
    // The container's clock is six hours from UTC, so a time read in the
    // wrong zone lands far outside this window.
    assert(m.since < started && m.since > started - 180_000, `${m.name} has been ${m.status} since ${new Date(m.since).toISOString()}`);
  }

  // A status page has no key to get wrong. A page that does not exist must
  // fail without the address in the message.
  const err = await read('no-such-page').then(() => null, (e) => e);
  assert(err, 'a status page that does not exist was read');
  assert.match(err.message, target.missing);
  assert(!err.message.includes('127.0.0.1'), `the error names the address: ${err.message}`);

  return `${monitors.filter((m) => m.status === 'up').length} up, ${monitors.filter((m) => m.status === 'down').length} down of ${monitors.length} monitors on the status page`;
}
