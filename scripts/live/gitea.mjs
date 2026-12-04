// Gitea and Forgejo for scripts/check-live.mjs: one adapter, two projects that
// drifted apart after the fork. Each gets two users, three repositories and
// two issues, and the adapter has to count what the signed-in user would see.
import assert from 'node:assert/strict';

export const targets = [
  { name: 'Gitea latest', url: 'http://127.0.0.1:38220', service: 'gitea', cli: 'gitea' },
  { name: 'Forgejo 17', url: 'http://127.0.0.1:38221', service: 'forgejo', cli: 'forgejo' },
  { name: 'Forgejo 7.0.16', url: 'http://127.0.0.1:38222', service: 'forgejo-old', cli: 'forgejo' },
];

const PASSWORD = 'patchboard-live-check';

export async function ready(target) {
  const res = await fetch(`${target.url}/api/v1/version`, { signal: AbortSignal.timeout(4000) });
  return res.ok;
}

export async function check(target, { until, withSettings, exec }) {
  const { giteaAdapter } = await import('../../server/adapters/apps.ts');
  /** The app's own API, signed in by password as one of the two users. */
  const api = async (user, method, path, body) => {
    const res = await fetch(`${target.url}/api/v1${path}`, {
      method,
      headers: { Authorization: `Basic ${Buffer.from(`${user}:${PASSWORD}`).toString('base64')}`, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    assert(res.ok, `${method} ${path} as ${user} answered ${res.status}: ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : null;
  };
  const read = (token) => withSettings({ GITEA_URL: target.url, GITEA_TOKEN: token }, () => giteaAdapter().fetch());

  // The first user has to come from the command line: there is nobody to sign
  // in as yet. The server runs as git, and so must anything that opens its database.
  exec(target.service, 'su-exec', 'git', target.cli, 'admin', 'user', 'create', '--admin', '--username', 'owner', '--password', PASSWORD, '--email', 'owner@example.invalid', '--must-change-password=false');
  await api('owner', 'POST', '/admin/users', { username: 'visitor', password: PASSWORD, email: 'visitor@example.invalid', must_change_password: false });

  // Exactly the access the Connections page asks for, and no more.
  const token = (await api('owner', 'POST', '/users/owner/tokens', { name: 'patchboard-live-check', scopes: ['read:notification', 'read:repository'] })).sha1;

  assert.deepEqual(await read(token), { unread: 0, repos: 0, webUrl: target.url });

  await api('owner', 'POST', '/user/repos', { name: 'live-check-public', auto_init: true });
  await api('owner', 'POST', '/user/repos', { name: 'live-check-private', private: true });
  // Somebody else's public repository counts too: the tile says how many there are, not how many are yours.
  await api('visitor', 'POST', '/user/repos', { name: 'live-check-visitor' });
  assert.deepEqual(await read(token), { unread: 0, repos: 3, webUrl: target.url });

  // An issue from someone else on a repository you own is a notification.
  for (const n of [1, 2]) await api('visitor', 'POST', '/repos/owner/live-check-public/issues', { title: `Live check ${n}`, body: 'Nothing to fix here.' });
  // Notifications leave a queue a moment after the issue is saved.
  await until(async () => (await api('owner', 'GET', '/notifications/new')).new === 2, 'two unread notifications', 60);
  assert.deepEqual(await read(token), { unread: 2, repos: 3, webUrl: target.url });

  // Read one: it leaves the count.
  const [thread] = await api('owner', 'GET', '/notifications');
  await api('owner', 'PATCH', `/notifications/threads/${thread.id}`);
  const counts = await read(token);
  assert.deepEqual(counts, { unread: 1, repos: 3, webUrl: target.url });

  await assert.rejects(read('not-a-token'), (err) => {
    assert.match(err.message, /^HTTP 401\b/);
    assert(!err.message.includes('127.0.0.1'), `the error names the address: ${err.message}`);
    return true;
  });

  const { version } = await api('owner', 'GET', '/version');
  return `${counts.unread} unread, ${counts.repos} repositories (it reports ${version})`;
}
