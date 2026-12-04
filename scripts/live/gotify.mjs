// Gotify for scripts/check-live.mjs. Gotify is a notification channel, not
// something Patchboard polls: the check sends through server/notify.ts and
// reads the messages back from Gotify to see what arrived.
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const targets = [
  { name: 'Gotify 2.6.3', url: 'http://127.0.0.1:38274' },
  { name: 'Gotify latest', url: 'http://127.0.0.1:38271' },
];

// A throwaway, set in gotify.yml.
const ADMIN = `Basic ${Buffer.from('admin:patchboard-live-check').toString('base64')}`;

export async function ready(target) {
  const res = await fetch(`${target.url}/health`, { signal: AbortSignal.timeout(4000) });
  return res.ok;
}

export async function check(target, { withSettings }) {
  const api = async (path, init = {}) => {
    const res = await fetch(`${target.url}${path}`, { ...init, headers: { Authorization: ADMIN, ...(init.body ? { 'Content-Type': 'application/json' } : {}) }, signal: AbortSignal.timeout(10_000) });
    const text = await res.text();
    assert(res.ok, `${init.method ?? 'GET'} ${path} answered ${res.status}: ${text.slice(0, 200)}`);
    return JSON.parse(text);
  };
  const app = await api('/application', { method: 'POST', body: JSON.stringify({ name: 'Patchboard live check' }) });

  // notify.ts opens the database as it loads, so it loads with a data folder outside the repository.
  const scratch = { DATA_DIR: join(tmpdir(), 'patchboard-live-check') };
  const { send } = await withSettings(scratch, () => import('../../server/notify.ts'));
  const settings = (token) => ({ ...scratch, GOTIFY_URL: `${target.url}/`, GOTIFY_TOKEN: token, PATCHBOARD_URL: 'http://patchboard.invalid/' });
  const deliver = (message, token = app.token) => withSettings(settings(token), () => send(message, 'gotify'));
  const arrived = async () => (await api(`/application/${app.id}/message`)).messages.map(({ title, message, priority, extras }) => ({ title, message, priority, extras }));

  assert.deepEqual(await arrived(), []);

  // What the Test button sends: no link of its own, so a tap opens Patchboard.
  await deliver({ title: 'Patchboard can reach you here', body: 'Problems that last two minutes will show up like this, and again when they clear.', level: 'test' });
  // An alert, with the characters a header could not carry and a page to open.
  await deliver({ title: 'Garage 31 °C: café NAS is down', body: "Portainer can't reach it.\nSecond line.", level: 'critical', href: '/alerts' });
  await deliver({ title: 'Fixed: backup is late', body: 'It cleared on its own or someone fixed it.', level: 'resolved', href: 'https://example.invalid/runbook' });
  const click = (url) => ({ 'client::notification': { click: { url } } });
  // Gotify lists the newest first.
  assert.deepEqual(await arrived(), [
    { title: 'Fixed: backup is late', message: 'It cleared on its own or someone fixed it.', priority: 2, extras: click('https://example.invalid/runbook') },
    { title: 'Garage 31 °C: café NAS is down', message: "Portainer can't reach it.\nSecond line.", priority: 8, extras: click('http://patchboard.invalid/alerts') },
    { title: 'Patchboard can reach you here', message: 'Problems that last two minutes will show up like this, and again when they clear.', priority: 4, extras: click('http://patchboard.invalid') },
  ]);

  const wrong = await deliver({ title: 'Never arrives', body: 'Sent with a wrong token.', level: 'warn' }, 'not-a-token').then(() => null, (err) => err);
  assert(wrong, 'a wrong application token was accepted');
  assert.match(wrong.message, /^HTTP 401\b/);
  assert(!wrong.message.includes('127.0.0.1') && !wrong.message.includes('not-a-token'), `the error names the address or the token: ${wrong.message}`);
  assert.equal((await arrived()).length, 3);

  const { version } = await api('/version');
  return `3 notifications arrived with title, body, priority and link intact; a wrong token got "${wrong.message}" (it reports ${version})`;
}
