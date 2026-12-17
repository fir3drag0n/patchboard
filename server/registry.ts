// Asks an image registry whether a tag has moved past the image a container
// runs. Any registry that speaks the Docker Registry HTTP API: it answers the
// first request with a challenge naming where to get a token, Patchboard gets
// one (anonymous for a public image, with a saved sign-in for a private one)
// and asks again. A HEAD for the tag's digest comes first, which Docker Hub
// doesn't count against its pull limit. Only when that digest isn't one the
// container's image already has does Patchboard read the manifests, to find
// the image for this machine's platform and compare that, so a rebuild for
// another processor is not news.

import { createHash } from 'node:crypto';

export interface ImageRef {
  /** Where to ask: registry-1.docker.io for Docker Hub. */
  registry: string;
  repo: string;
  tag: string;
}

/** What Docker says about the image a container runs. */
export interface LocalImage {
  id: string;
  repoDigests: string[];
  os?: string;
  arch?: string;
  variant?: string;
}

export type Answer = { state: 'current' | 'newer'; digest: string } | { state: 'unknown'; reason: string };

export interface Login {
  user: string;
  secret: string;
}

const HUB = 'registry-1.docker.io';

/** "lscr.io/linuxserver/sonarr:latest" -> where to ask, and for what. Null for a digest-pinned or malformed reference. */
export function parseImageRef(ref: string): ImageRef | null {
  const s = ref.trim();
  if (!s || s.includes('@') || /\s/.test(s)) return null;
  const slash = s.indexOf('/');
  const first = slash > 0 ? s.slice(0, slash) : '';
  const hasHost = /[.:]/.test(first) || first === 'localhost';
  let registry = hasHost ? first.toLowerCase() : HUB;
  if (registry === 'docker.io' || registry === 'index.docker.io') registry = HUB;
  let rest = hasHost ? s.slice(slash + 1) : s;
  const colon = rest.lastIndexOf(':');
  const tag = colon > rest.lastIndexOf('/') ? rest.slice(colon + 1) : 'latest';
  if (colon > rest.lastIndexOf('/')) rest = rest.slice(0, colon);
  if (registry === HUB && !rest.includes('/')) rest = `library/${rest}`;
  if (!rest || !/^[a-z0-9._/-]+$/.test(rest) || !/^[\w][\w.-]{0,127}$/.test(tag)) return null;
  return { registry, repo: rest, tag };
}

const INDEX = ['application/vnd.oci.image.index.v1+json', 'application/vnd.docker.distribution.manifest.list.v2+json'];
const SINGLE = ['application/vnd.oci.image.manifest.v1+json', 'application/vnd.docker.distribution.manifest.v2+json'];
const ACCEPT = [...INDEX, ...SINGLE].join(', ');

/** `Bearer realm="https://auth.docker.io/token",service="registry.docker.io",scope="repository:library/nginx:pull"` */
export function parseChallenge(header: string | null): { scheme: string; params: Record<string, string> } | null {
  if (!header) return null;
  const m = /^\s*(\w+)\s*(.*)$/.exec(header);
  if (!m) return null;
  const params: Record<string, string> = {};
  for (const p of m[2].matchAll(/(\w+)="([^"]*)"/g)) params[p[1].toLowerCase()] = p[2];
  return { scheme: m[1].toLowerCase(), params };
}

/** A registry and its sign-in service may be different hosts, but only of one site: lscr.io's tokens come from ghcr.io. */
function mayShareLogin(registry: string, realm: string): boolean {
  const site = (h: string) => h.split('.').slice(-2).join('.');
  const known: Record<string, string[]> = { [HUB]: ['auth.docker.io'], 'lscr.io': ['ghcr.io'] };
  return realm === registry || site(realm) === site(registry) || (known[registry] ?? []).includes(realm);
}

const WAIT = 15 * 60_000;

/** Too many requests for now: the registry asked for a pause. */
export class Busy extends Error {}

export class RegistryClient {
  private tokens = new Map<string, { token: string; until: number }>();
  /** Per registry host: no requests before this time, after a 429. */
  private pausedUntil = new Map<string, number>();
  /** What a tag digest holds for one platform, so an unchanged tag isn't read again. */
  private resolved = new Map<string, { digest: string; platform?: string; config: string }>();

  private fetcher: typeof fetch;
  private loginFor: (registry: string) => Login | undefined;
  private now: () => number;

  constructor(fetcher: typeof fetch = fetch, loginFor: (registry: string) => Login | undefined = () => undefined, now: () => number = Date.now) {
    this.fetcher = fetcher;
    this.loginFor = loginFor;
    this.now = now;
  }

  /** When this registry can be asked again, if it asked for a pause. */
  paused(registry: string): number | undefined {
    const t = this.pausedUntil.get(registry);
    return t && t > this.now() ? t : undefined;
  }

  private async send(url: string, method: string, headers: Record<string, string>): Promise<Response> {
    // A registry that redirects a manifest elsewhere doesn't get its token followed there.
    return this.fetcher(url, { method, headers, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
  }

  /** One manifest request, with the sign-in dance the registry asks for. */
  async manifest(ref: ImageRef, reference: string, method: 'HEAD' | 'GET'): Promise<Response> {
    if (this.paused(ref.registry)) throw new Busy(ref.registry);
    const url = `https://${ref.registry}/v2/${ref.repo}/manifests/${reference}`;
    const key = `${ref.registry}/${ref.repo}`;
    const headers: Record<string, string> = { Accept: ACCEPT, 'User-Agent': 'Patchboard (update check)' };
    const cached = this.tokens.get(key);
    if (cached && cached.until > this.now()) headers.Authorization = `Bearer ${cached.token}`;
    let res = await this.send(url, method, headers);
    if (res.status === 401) {
      const auth = await this.authorize(ref, parseChallenge(res.headers.get('www-authenticate')));
      if (auth) res = await this.send(url, method, { ...headers, Authorization: auth });
    }
    if (res.status === 429) {
      const after = Number(res.headers.get('retry-after'));
      this.pausedUntil.set(ref.registry, this.now() + (after > 0 ? Math.min(after * 1000, 6 * 60 * 60_000) : WAIT));
      throw new Busy(ref.registry);
    }
    return res;
  }

  private async authorize(ref: ImageRef, challenge: ReturnType<typeof parseChallenge>): Promise<string | null> {
    const login = this.loginFor(ref.registry);
    const basic = login ? `Basic ${Buffer.from(`${login.user}:${login.secret}`).toString('base64')}` : undefined;
    if (challenge?.scheme === 'basic') return basic ?? null;
    if (challenge?.scheme !== 'bearer' || !challenge.params.realm) return null;
    let realm: URL;
    try {
      realm = new URL(challenge.params.realm);
    } catch {
      return null;
    }
    if (realm.protocol !== 'https:') return null;
    if (challenge.params.service) realm.searchParams.set('service', challenge.params.service);
    realm.searchParams.set('scope', challenge.params.scope || `repository:${ref.repo}:pull`);
    const headers: Record<string, string> = { 'User-Agent': 'Patchboard (update check)' };
    // A sign-in goes only to the registry's own sign-in service.
    if (basic && mayShareLogin(ref.registry, realm.hostname)) headers.Authorization = basic;
    const res = await this.fetcher(realm.toString(), { headers, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    if (res.status === 429) {
      this.pausedUntil.set(ref.registry, this.now() + WAIT);
      throw new Busy(ref.registry);
    }
    if (!res.ok) return null;
    const body = (await res.json().catch(() => ({}))) as { token?: string; access_token?: string; expires_in?: number };
    const token = body.token ?? body.access_token;
    if (!token) return null;
    const life = Math.max(60, Math.min(body.expires_in ?? 300, 3600)) * 1000;
    this.tokens.set(`${ref.registry}/${ref.repo}`, { token, until: this.now() + life - 10_000 });
    return `Bearer ${token}`;
  }

  /** Whether the registry's image for this tag is the one the container runs. */
  async check(refText: string, local: LocalImage): Promise<Answer> {
    const ref = parseImageRef(refText);
    if (!ref) return { state: 'unknown', reason: refText.includes('@') ? 'Pinned to a digest, so it never moves.' : 'Not an image reference Patchboard can read.' };
    const mine = new Set([local.id, ...local.repoDigests.map((d) => d.split('@')[1]).filter(Boolean)]);
    if (!local.repoDigests.length) return { state: 'unknown', reason: 'Built here, so there is nothing to compare.' };
    try {
      const head = await this.manifest(ref, ref.tag, 'HEAD');
      const said = head.status === 200 ? head.headers.get('docker-content-digest') : null;
      if (head.status === 401 || head.status === 403) return { state: 'unknown', reason: 'The registry wants a sign-in for this image, or has none by that name.' };
      if (head.status === 404) return { state: 'unknown', reason: `The registry has no ${ref.tag} tag for this image.` };
      if (head.status !== 200) return { state: 'unknown', reason: `The registry answered ${head.status}.` };
      if (said && mine.has(said)) return { state: 'current', digest: said };
      // A new tag digest: which image it holds for this platform. Docker Hub
      // counts a manifest read as a pull, so each answer is kept: the next
      // look at an unchanged tag costs only the HEAD.
      const platform = `${local.os ?? 'linux'}/${local.arch ?? 'amd64'}${local.variant ? `/${local.variant}` : ''}`;
      const key = said ? `${ref.registry}/${ref.repo}@${said}|${platform}` : '';
      let ids = key ? this.resolved.get(key) : undefined;
      if (!ids) {
        const found = await this.resolve(ref, said ?? ref.tag, local);
        if ('reason' in found) return { state: 'unknown', reason: found.reason };
        ids = found;
        if (key) {
          if (this.resolved.size > 2000) this.resolved.clear();
          this.resolved.set(key, ids);
        }
      }
      const digest = said ?? ids.digest;
      // Docker's image id is the digest of the image's config: the same config is the same image.
      return { state: [ids.digest, ids.platform, ids.config].some((d) => d && mine.has(d)) ? 'current' : 'newer', digest };
    } catch (err) {
      if (err instanceof Busy) return { state: 'unknown', reason: 'The registry asked Patchboard to wait. It tries again later.' };
      return { state: 'unknown', reason: 'Couldn’t reach the registry.' };
    }
  }

  /** The tag's digest, this platform's manifest digest and its image's config digest. */
  private async resolve(ref: ImageRef, reference: string, local: LocalImage): Promise<{ digest: string; platform?: string; config: string } | { reason: string }> {
    const top = await this.readManifest(ref, reference);
    if ('reason' in top) return top;
    let single = top;
    let platform: string | undefined;
    if (top.body.manifests) {
      const want = top.body.manifests.find(
        (m) => m.platform?.os === (local.os ?? 'linux') && m.platform?.architecture === (local.arch ?? 'amd64') && (!local.variant || !m.platform.variant || m.platform.variant === local.variant),
      );
      if (!want) return { reason: `The registry has no ${local.os ?? 'linux'}/${local.arch ?? 'amd64'} image for this tag.` };
      platform = want.digest;
      const sub = await this.readManifest(ref, want.digest);
      if ('reason' in sub) return sub;
      single = sub;
    }
    const config = single.body.config?.digest;
    if (!config) return { reason: 'The registry’s manifest names no image.' };
    return { digest: top.digest, platform, config };
  }

  private async readManifest(ref: ImageRef, reference: string): Promise<{ digest: string; body: Manifest } | { reason: string }> {
    const res = await this.manifest(ref, reference, 'GET');
    if (res.status === 401 || res.status === 403) return { reason: 'The registry wants a sign-in for this image, or has none by that name.' };
    if (res.status !== 200) return { reason: `The registry answered ${res.status}.` };
    const bytes = Buffer.from(await res.arrayBuffer());
    const digest = res.headers.get('docker-content-digest') ?? `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
    try {
      return { digest, body: JSON.parse(bytes.toString('utf8')) as Manifest };
    } catch {
      return { reason: 'The registry sent a manifest Patchboard can’t read.' };
    }
  }
}

interface Manifest {
  mediaType?: string;
  config?: { digest?: string };
  manifests?: { digest: string; platform?: { os?: string; architecture?: string; variant?: string } }[];
}
