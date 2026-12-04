// ntfy for scripts/check-live.mjs. ntfy is a notification channel, not
// something Patchboard polls: the check sends through server/notify.ts and
// reads the topic back from the ntfy server to see what arrived. Only the
// local containers: nothing here goes to ntfy.sh.
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const targets = [
  { name: 'ntfy 1.31.0, open', url: 'http://127.0.0.1:38273', service: 'old' },
  { name: 'ntfy latest, sign-in required', url: 'http://127.0.0.1:38272', service: 'latest', locked: true },
];

const TOPIC = 'patchboard-live-check';

export async function ready(target) {
  const res = await fetch(`${target.url}/v1/health`, { signal: AbortSignal.timeout(4000) });
  return res.ok;
}

export async function check(target, { withSettings, exec }) {
  // A locked server needs a user and one of its access tokens. The password is a throwaway.
  let token = '';
  if (target.locked) {
    exec(target.service, 'sh', '-c', 'NTFY_PASSWORD=patchboard-live-check ntfy user add --role=admin live-check');
    token = /\btk_[a-z0-9]+/.exec(exec(target.service, 'ntfy', 'token', 'add', 'live-check'))?.[0] ?? '';
    assert(token, 'ntfy printed no access token');
  }

  // notify.ts opens the database as it loads, so it loads with a data folder outside the repository.
  const scratch = { DATA_DIR: join(tmpdir(), 'patchboard-live-check') };
  const { send } = await withSettings(scratch, () => import('../../server/notify.ts'));
  const deliver = (message, use = token) => withSettings({ ...scratch, NTFY_URL: `${target.url}/${TOPIC}/`, ...(use ? { NTFY_TOKEN: use } : {}), PATCHBOARD_URL: 'http://patchboard.invalid/' }, () => send(message, 'ntfy'));
  /** Every message the topic holds, oldest first, as ntfy serves it to a phone. */
  const arrived = async () => {
    const res = await fetch(`${target.url}/${TOPIC}/json?poll=1&since=all`, { headers: token ? { Authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(10_000) });
    const text = await res.text();
    assert(res.ok, `reading the topic answered ${res.status}: ${text.slice(0, 200)}`);
    return text.split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((m) => m.event === 'message').map(({ topic, title, message, priority, tags, click }) => ({ topic, title, message, priority, tags, click }));
  };

  assert.deepEqual(await arrived(), []);

  // What the Test button sends: no link of its own, so a tap opens Patchboard.
  await deliver({ title: 'Patchboard can reach you here', body: 'Problems that last two minutes will show up like this, and again when they clear.', level: 'test' });
  // An alert, with the characters a header could not carry and a page to open.
  await deliver({ title: 'Garage 31 °C: café NAS is down', body: "Portainer can't reach it.\nSecond line.", level: 'critical', href: '/alerts' });
  await deliver({ title: 'Fixed: backup is late', body: 'It cleared on its own or someone fixed it.', level: 'resolved', href: 'https://example.invalid/runbook' });
  assert.deepEqual(await arrived(), [
    { topic: TOPIC, title: 'Patchboard can reach you here', message: 'Problems that last two minutes will show up like this, and again when they clear.', priority: 3, tags: ['wave'], click: 'http://patchboard.invalid' },
    { topic: TOPIC, title: 'Garage 31 °C: café NAS is down', message: "Portainer can't reach it.\nSecond line.", priority: 5, tags: ['rotating_light'], click: 'http://patchboard.invalid/alerts' },
    { topic: TOPIC, title: 'Fixed: backup is late', message: 'It cleared on its own or someone fixed it.', priority: 2, tags: ['white_check_mark'], click: 'https://example.invalid/runbook' },
  ]);

  let refused = 'it takes anyone';
  if (target.locked) {
    for (const [use, status] of [['tk_notatokenatall0000000000000000', 401], [null, 403]]) {
      const wrong = await deliver({ title: 'Never arrives', body: 'Sent without the right token.', level: 'warn' }, use).then(() => null, (err) => err);
      assert(wrong, use ? 'a wrong access token was accepted' : 'a locked server took a message with no token');
      assert.match(wrong.message, new RegExp(`^HTTP ${status}\\b`));
      assert(!wrong.message.includes('127.0.0.1') && !wrong.message.includes(TOPIC), `the error names the address or the topic: ${wrong.message}`);
      if (use) refused = `a wrong token got "${wrong.message}"`;
    }
    assert.equal((await arrived()).length, 3);
  }

  // ntfy 1 has no --version flag and no page that names its version.
  let version;
  try {
    version = /\d+\.\d+\.\d+/.exec(exec(target.service, 'ntfy', '--version'))?.[0];
  } catch {
    version = undefined;
  }
  return `3 notifications arrived with title, body, priority, tag and link intact; ${refused} (it reports ${version ?? 'no version'})`;
}
