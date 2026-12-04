// Paperless-ngx for scripts/check-live.mjs: three releases, three documents
// each, and the adapter has to count them the way Paperless itself does.
import assert from 'node:assert/strict';

export const targets = [
  { name: 'Paperless-ngx 2.13.5', url: 'http://127.0.0.1:38113' },
  { name: 'Paperless-ngx 2.20.15', url: 'http://127.0.0.1:38120' },
  { name: 'Paperless-ngx latest', url: 'http://127.0.0.1:38135' },
];

/** Up once the API answers at all: 401 without a token is an answer. */
export async function ready(target) {
  const res = await fetch(`${target.url}/api/`, { signal: AbortSignal.timeout(4000) });
  return res.status < 500;
}

export async function check(target, { until }) {
  const { fetchPaperless } = await import('../../server/adapters/apps.ts');
  const api = async (path, init = {}) => {
    const res = await fetch(`${target.url}${path}`, { ...init, headers: { ...(token ? { Authorization: `Token ${token}` } : {}), ...init.headers }, signal: AbortSignal.timeout(20_000) });
    const text = await res.text();
    assert(res.ok, `${init.method ?? 'GET'} ${path} answered ${res.status}: ${text.slice(0, 200)}`);
    return JSON.parse(text);
  };
  const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  let token = '';
  token = (await api('/api/token/', json('POST', { username: 'admin', password: 'patchboard-live-check' }))).token;

  // A fresh install has no inbox tag: Paperless says null, the tile says 0.
  assert.deepEqual(await fetchPaperless(target.url, token), { total: 0, inbox: 0, webUrl: target.url });

  const tag = await api('/api/tags/', json('POST', { name: 'Inbox', is_inbox_tag: true, matching_algorithm: 0 }));
  for (const n of [1, 2, 3]) {
    const form = new FormData();
    form.set('title', `Live check ${n}`);
    form.set('document', new Blob([`Patchboard live check, document ${n}.\nNothing to file here.\n`], { type: 'text/plain' }), `live-check-${n}.txt`);
    await api('/api/documents/post_document/', { method: 'POST', body: form });
  }
  await until(async () => (await api('/api/documents/')).count === 3, 'Paperless consumed three documents', 180);
  assert.deepEqual(await fetchPaperless(target.url, token), { total: 3, inbox: 3, webUrl: target.url });

  // File one: it leaves the inbox and stays in the total.
  const first = (await api('/api/documents/')).results[0];
  await api(`/api/documents/${first.id}/`, json('PATCH', { tags: first.tags.filter((t) => t !== tag.id) }));
  const counts = await fetchPaperless(target.url, token);
  assert.deepEqual(counts, { total: 3, inbox: 2, webUrl: target.url });

  await assert.rejects(fetchPaperless(target.url, 'not-a-token'), /^Error: HTTP 401\b/);

  const version = (await fetch(`${target.url}/api/statistics/`, { headers: { Authorization: `Token ${token}` } })).headers.get('x-version');
  return `${counts.total} documents, ${counts.inbox} in the inbox (it reports ${version ?? "no version"})`;
}
