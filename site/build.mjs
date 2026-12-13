// Builds patchboard.run into site/dist: one landing page made from the
// repository itself. The integration list and its count come from
// shared/integrations.ts, the pictures from docs/screenshots, the numbers
// from the changelog, the tests and the catalogs, so the site cannot say
// something the app does not do.
//
//   npm run site            build into site/dist
//   npm run site:check      build without the network into a temporary
//                           folder and check the page says what the
//                           repository says; CI runs this
//
// Every integration's icon is a file in site/icons, named <integration id>.svg
// or .png and drawn to read on the dark page. The build fails when one is missing. Run from the repository root.
import { mkdirSync, writeFileSync, copyFileSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { INTEGRATIONS, CATEGORIES } from '../shared/integrations.ts';
const CHECK = process.argv.includes('--check');
const OUT = CHECK ? mkdtempSync(join(tmpdir(), 'pb-site-')).replace(/\\/g, '/') : (process.argv[2] ?? 'site/dist');
for (const d of ['', '/img', '/icons', '/fonts']) mkdirSync(OUT + d, { recursive: true });
for (const s of ['home', 'theme-graphite-light', 'container', 'stacks-updates', 'needs-you', 'server', 'upcoming', 'downloads', 'phone-home', 'phone-server', 'phone-container', 'phone-stacks', 'phone-upcoming', 'phone-weather', 'wall-clock']) copyFileSync(`docs/screenshots/${s}.webp`, `${OUT}/img/${s}.webp`);
copyFileSync('node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2', `${OUT}/fonts/geist.woff2`);
copyFileSync('web/public/favicon.png', `${OUT}/favicon.png`);
copyFileSync('web/public/favicon-light.png', `${OUT}/favicon-light.png`);
copyFileSync('web/public/icon-512.png', `${OUT}/icon-512.png`);
copyFileSync('site/site.css', `${OUT}/site.css`);
copyFileSync('docs/screenshots/panel.png', `${OUT}/img/panel.png`);
copyFileSync('docs/brand/social-preview.png', `${OUT}/social-preview.png`);
copyFileSync('docs/brand/social-docker.png', `${OUT}/social-docker.png`);

// Things that are not a product: drawn here in the page's own ink, 24 grid, 1.75 stroke.
const G = (d) => `<svg class="glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const GLYPH = {
  weather: G('<circle cx="8" cy="8" r="3"/><path d="M8 2v1M2 8h1M3.8 3.8l.7.7M12.2 3.8l-.7.7M9 19h8a4 4 0 0 0 0-8 5 5 0 0 0-9.6 1.5A3.3 3.3 0 0 0 9 19Z"/>'),
  wake: G('<path d="M12 3v9"/><path d="M6.3 6.8a8 8 0 1 0 11.4 0"/>'),
  webhook: G('<circle cx="6" cy="17" r="2.5"/><circle cx="18" cy="17" r="2.5"/><circle cx="12" cy="6" r="2.5"/><path d="M12 8.5 8 15M8.5 17h7M13.5 8 17 14.8"/>'),
  email: G('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3.5 7 8.5 6 8.5-6"/>'),
  calendar: G('<rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/>'),
  checks: G('<path d="M3 12h4l2.5-6 4 12 2.5-6h5"/>'),
  backups: G('<path d="M4 7c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3Z"/><path d="M4 7v10c0 1.700 3.6 3 8 3s8-1.300 8-3V7M4 12c0 1.700 3.600 3 8 3s8-1.300 8-3"/>'),
  updates: G('<path d="M12 4v11M7.500 10.500 12 15l4.500-4.500M5 20h14"/>'),
  runbook: G('<path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3Z"/><path d="M9 9h6M9 13h6"/>'),
  system: G('<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.500h.01M7 16.500h.01"/>'),
};
const by = new Map(INTEGRATIONS.map((i) => [i.id, i]));
const have = {};
for (const f of readdirSync('site/icons')) { copyFileSync(`site/icons/${f}`, `${OUT}/icons/${f}`); const id = f.replace(/\.\w+$/, ''); if (have[id]) { console.error(`site: two icons for ${id} in site/icons`); process.exit(1); } have[id] = f; }
const miss = INTEGRATIONS.filter((i) => !GLYPH[i.id] && !have[i.id]).map((i) => i.id);
if (miss.length) { console.error(`site: no icon in site/icons for ${miss.join(', ')}`); process.exit(1); }
// Width and height of a WebP or PNG, so every picture reserves its space before it loads.
const size = (file) => { const b = readFileSync(file); if (b.toString('latin1', 1, 4) === 'PNG') return [b.readUInt32BE(16), b.readUInt32BE(20)]; const k = b.toString('latin1', 12, 16); if (k === 'VP8X') return [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1]; if (k === 'VP8L') { const n = b.readUInt32LE(21); return [(n & 0x3fff) + 1, ((n >> 14) & 0x3fff) + 1]; } return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff]; };
const wh = (name) => { const [w, h] = size(`${OUT}/img/${name}`); return `width="${w}" height="${h}"`; };
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const first = (s) => esc(s.replace(/^Required\.\s*/, '').split(/(?<=\.)\s/)[0]);
const pic = (i, attrs = '') => `<img src="icons/${have[i.id]}" alt="" ${attrs}>`;
const icon = (i) => GLYPH[i.id] ?? (have[i.id] ? pic(i, 'loading="lazy" width="28" height="28"') : `<span class="mono">${esc(i.name[0])}</span>`);
const MARK = `<svg class="mark" viewBox="0 0 300 334" aria-hidden="true"><path class="bowl" d="M0 12Q0 0 12 0H185A115 115 0 0 1 185 230H76L0 190V162H185A47 47 0 0 0 185 68H12Q0 68 0 56Z"/><path fill="#3b82f6" d="M0 190L76 230V290.98A5 5 0 0 1 73.33 295.41L7.33 330.14A5 5 0 0 1 0 325.72Z"/></svg>`;
const withIcon = INTEGRATIONS.filter((i) => have[i.id]);
// Scattered start places for the scroll moment: a ring-ish spread, set once so it never jumps.
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
// A grid above and below the sentence, each icon nudged inside its own cell, so none covers another.
const cells = []; for (const y of [-38, -28.5, -19, 19, 28.5, 38]) for (let c = 0; c < 11; c++) cells.push([-43 + c * 8.6, y]);
for (let k = cells.length - 1; k > 0; k--) { const j = Math.floor(rnd() * (k + 1)); [cells[k], cells[j]] = [cells[j], cells[k]]; }
const float = withIcon.slice(0, 44).map((i, n) => { const [cx, cy] = cells[n]; const x = cx + (rnd() - 0.5) * 2.4, y = cy + (rnd() - 0.5) * 2.4; return pic(i, `width="44" height="44" style="--x:${x.toFixed(1)}vw;--y:${y.toFixed(1)}vh;--s:${(0.75 + rnd() * 0.45).toFixed(2)};--d:${(rnd() * 0.25).toFixed(2)}"`); }).join('');
// Words people search by that an integration's own text does not use.
const ALSO = { truenas: 'zfs nas pool', unraid: 'nas array', synology: 'nas', qnap: 'nas', plex: 'movies films tv shows music', jellyfin: 'movies films tv shows music', emby: 'movies films tv shows music', tautulli: 'plex stats history', tracearr: 'streams stats', sonarr: 'tv shows series episodes', radarr: 'movies films', lidarr: 'music albums', readarr: 'books ebooks', navidrome: 'music', audiobookshelf: 'audiobooks podcasts', kavita: 'books comics manga', komga: 'comics manga', overseerr: 'requests overseerr jellyseerr', prowlarr: 'indexers', bazarr: 'subtitles', qbit: 'torrents', transmission: 'torrents', deluge: 'torrents', sabnzbd: 'usenet', nzbget: 'usenet', tailscale: 'vpn', pihole: 'dns ads', adguard: 'dns ads', unifi: 'wifi network ubiquiti', traefik: 'proxy', npm: 'proxy', authentik: 'sso login', immich: 'photos', frigate: 'cameras nvr', homeassistant: 'smart home lights', tessie: 'tesla car', nut: 'ups battery power', scrutiny: 'smart disks drives', proxmox: 'vm virtual machines lxc', pbs: 'backups proxmox', backrest: 'backups restic', paperless: 'documents', nextcloud: 'files cloud', miniflux: 'rss feeds news', fastmail: 'mail email', mailcow: 'mail email', uptimekuma: 'uptime monitoring', gatus: 'uptime monitoring', healthchecks: 'cron monitoring', grafana: 'graphs', prometheus: 'metrics', netdata: 'metrics', glances: 'metrics', beszel: 'metrics', speedtest: 'internet speed', bitaxe: 'bitcoin miner', gitea: 'git', portainer: 'docker containers', dozzle: 'logs', diun: 'image updates', syncthing: 'sync files', wake: 'wake on lan wol', weather: 'forecast' };
const cats = CATEGORIES.map(([name, ids]) => `<section class="cat"><h3>${name}</h3><ul>${ids.map((id) => by.get(id)).filter(Boolean).map((i) => `<li data-k="${esc(`${i.name} ${i.adds} ${ALSO[i.id] ?? ''} ${name}`).replace(/"/g, '&quot;')}"><details name="int"><summary>${icon(i)}<b>${esc(i.name)}</b></summary><p>${first(i.adds)} <a href="https://github.com/sourpatchdad/patchboard/blob/main/docs/INTEGRATIONS.md#${i.id}">How to connect it</a></p></details></li>`).join('')}</ul></section>`).join('');
// A phone gets the phone's own screenshot of the same page: the wide one is unreadable at that size.
const feature = (img, small, title, body, alt, flip, short) => `<section class="feat${flip ? ' flip' : ''}"><div><h2>${title}</h2><p>${body}</p></div><figure class="crop${short ? ' short' : ''}"><picture><source media="(max-width: 760px)" srcset="img/${small}.webp" ${wh(small + '.webp')}><img src="img/${img}.webp" alt="${alt}" loading="lazy" ${wh(img + '.webp')}></picture></figure></section>`;
// The numbers the open source section shows, counted from the repository at build time.
const releases = (readFileSync('CHANGELOG.md', 'utf8').match(/^## \d/gm) ?? []).length;
const tests = readdirSync('server/test').filter((f) => f.endsWith('.test.ts')).reduce((n, f) => n + (readFileSync(`server/test/${f}`, 'utf8').match(/^\s*test\(/gm) ?? []).length, 0);
const languages = 1 + readdirSync('web/i18n').filter((f) => f.endsWith('.json')).length;
let stars = 0;
if (!CHECK) try {
  // Only a whole number from GitHub's answer reaches the page.
  const n = Number((await (await fetch('https://api.github.com/repos/sourpatchdad/patchboard', { signal: AbortSignal.timeout(8000) })).json()).stargazers_count);
  stars = Number.isSafeInteger(n) && n > 0 ? n : 0;
} catch {}
const GH = '<svg class="gh" viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8 0a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38v-1.33c-2.23.48-2.7-1.07-2.7-1.07-.36-.93-.89-1.170-.89-1.170-.73-.5.06-.49.06-.49.8.06 1.230.83 1.230.83.71 1.220 1.870.87 2.330.66.07-.52.28-.87.5-1.070-1.780-.2-3.640-.89-3.640-3.950 0-.87.31-1.590.82-2.150-.08-.2-.36-1.020.08-2.120 0 0 .67-.21 2.2.82a7.600 7.600 0 0 1 4 0c1.530-1.040 2.200-.82 2.200-.82.44 1.100.16 1.920.08 2.120.51.56.82 1.270.82 2.150 0 3.070-1.870 3.750-3.650 3.950.29.25.54.73.54 1.480v2.190c0 .21.15.46.55.38A8 8 0 0 0 8 0Z"/></svg>';
const starChip = stars ? `<span class="chip">\u2605 ${stars}</span>` : '';
// Sources flowing into the mark: one line per category, drawn once.
const flow = (() => { const names = CATEGORIES.map(([n]) => n), H = 34, h = names.length * H; return `<svg class="flow" viewBox="0 0 420 ${h}" role="img" aria-label="Seven kinds of source feed one page">${names.map((n, i) => { const y = i * H + H / 2; return `<text x="0" y="${y + 4}">${n}</text><path d="M168 ${y}C260 ${y} 250 ${h / 2} 340 ${h / 2}"/>`; }).join('')}<g transform="translate(352 ${h / 2 - 29}) scale(0.175)"><path class="bowl" d="M0 12Q0 0 12 0H185A115 115 0 0 1 185 230H76L0 190V162H185A47 47 0 0 0 185 68H12Q0 68 0 56Z"/><path fill="#3b82f6" d="M0 190L76 230V290.98A5 5 0 0 1 73.33 295.41L7.33 330.14A5 5 0 0 1 0 325.72Z"/></g></svg>`; })();
const N = INTEGRATIONS.length;
const VERSION = JSON.parse(readFileSync('package.json', 'utf8')).version;
const DESC = `Patchboard is a free, open source homelab dashboard. It finds your Docker apps, watches your home server and puts what needs you at the top, with an alert when something breaks. ${N} integrations, no YAML.`;
// Questions people ask before they install. The same text feeds the page and the structured data.
const FAQ = [
  ['What is Patchboard?', `Patchboard is a free, open source dashboard and start page for a home server or homelab. It reads the Docker socket, finds the apps you run, and shows what needs you at the top of Home: a stopped container, a pool filling up, a stuck download.`],
  ['How is it different from Homepage, Homarr or Dashy?', 'Patchboard puts what needs you at the top of Home: a stopped container, a full pool, a stuck download. It finds your Docker containers on its own, and you read their logs, restart them and update them from the same page. You set it up in the browser, and it has its own layouts for a phone, a wall tablet and an e-ink panel.'],
  ['What does it run on?', 'Any machine that runs Docker with Compose: a Linux server, TrueNAS, Unraid, Synology, QNAP or a Raspberry Pi. Patchboard is one container and keeps its settings in one data folder.'],
  ['Do I have to write YAML?', `No. You connect each of the ${N} integrations in Settings with an address and a key. If you come from Homepage, Patchboard imports its services.yaml and bookmarks.yaml.`],
  ['Which apps does it work with?', 'Plex, Jellyfin, Emby, Sonarr, Radarr, qBittorrent, SABnzbd, Home Assistant, Pi-hole, AdGuard Home, UniFi, Proxmox, TrueNAS, Unraid, Uptime Kuma, Immich, Paperless-ngx and more. The full list is above, with what each one adds.'],
  ['What can it do to my containers?', 'With the Docker socket it can start, stop, restart and update them, and it rolls back an update that comes back unhealthy. Read-only mode turns the actions off, and a socket proxy narrows what it can reach. SECURITY.md lists every permission.'],
  ['Does it work on a phone, a wall tablet or e-ink?', 'Yes. A phone has its own layout and installs to the home screen. A tablet on the wall shows a clock, the weather and what needs you. An e-ink panel gets a page in black and white.'],
  ['Does it send alerts?', 'Yes. Patchboard sends an alert through ntfy, Gotify, Pushover, Discord, email or a webhook when something needs you, so you do not have to keep the page open.'],
  ['Is it free?', 'Yes. The license is AGPL-3.0. Patchboard has no account, no telemetry and no paid version.'],
];
const faq = FAQ.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join('');
const LD = JSON.stringify({ '@context': 'https://schema.org', '@graph': [
  { '@type': 'SoftwareApplication', '@id': 'https://patchboard.run/#app', name: 'Patchboard', description: DESC, url: 'https://patchboard.run/', applicationCategory: 'UtilitiesApplication', applicationSubCategory: 'Homelab dashboard', operatingSystem: 'Docker, Linux', softwareVersion: VERSION, license: 'https://www.gnu.org/licenses/agpl-3.0.html', isAccessibleForFree: true, offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' }, image: 'https://patchboard.run/social-preview.png', screenshot: 'https://patchboard.run/img/home.webp', downloadUrl: 'https://github.com/sourpatchdad/patchboard', releaseNotes: 'https://github.com/sourpatchdad/patchboard/releases', inLanguage: ['en', 'de', 'es', 'fr', 'it', 'nl', 'pt-BR'], sameAs: ['https://github.com/sourpatchdad/patchboard', 'https://hub.docker.com/r/sourpatchdad/patchboard'], featureList: INTEGRATIONS.map((i) => i.name).join(', '), softwareRequirements: 'Docker with Compose', installUrl: 'https://patchboard.run/#install', softwareHelp: { '@type': 'CreativeWork', url: 'https://github.com/sourpatchdad/patchboard#docs' } },
  { '@type': 'SoftwareSourceCode', '@id': 'https://github.com/sourpatchdad/patchboard', name: 'Patchboard', codeRepository: 'https://github.com/sourpatchdad/patchboard', programmingLanguage: 'TypeScript', runtimePlatform: 'Node.js', license: 'https://www.gnu.org/licenses/agpl-3.0.html', targetProduct: { '@id': 'https://patchboard.run/#app' } },
  { '@type': 'WebSite', '@id': 'https://patchboard.run/#site', url: 'https://patchboard.run/', name: 'Patchboard' },
  { '@type': 'FAQPage', mainEntity: FAQ.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) },
] }).replace(/</g, '\\u003c');
writeFileSync(`${OUT}/robots.txt`, 'User-agent: *\nAllow: /\n\nSitemap: https://patchboard.run/sitemap.xml\n');
// The sitemap's date is the last commit that changed what the page shows. A
// shallow clone can't tell which commit that was, so it leaves the date out.
let changed = '';
try {
  if (execFileSync('git', ['rev-parse', '--is-shallow-repository'], { encoding: 'utf8' }).trim() === 'false') changed = execFileSync('git', ['log', '-1', '--format=%cs', '--', 'site', 'shared/integrations.ts', 'docs/screenshots', 'docs/brand', 'CHANGELOG.md'], { encoding: 'utf8' }).trim();
} catch {}
writeFileSync(`${OUT}/sitemap.xml`, `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${['/', '/docker'].map((u) => `<url><loc>https://patchboard.run${u}</loc>${changed ? `<lastmod>${changed}</lastmod>` : ''}</url>`).join('')}</urlset>\n`);
// A plain-text summary for assistants that read llms.txt.
writeFileSync(`${OUT}/llms.txt`, `# Patchboard\n\n> ${DESC}\n\nVersion ${VERSION}. License AGPL-3.0. No account, no telemetry, no paid version.\n\n## Install\n\n    mkdir patchboard && cd patchboard\n    curl -fsSL https://raw.githubusercontent.com/sourpatchdad/patchboard/main/examples/docker-compose.yml -o docker-compose.yml\n    docker compose up -d\n\nThen open http://your-server:3200. A demo with sample data runs at https://demo.patchboard.run.\n\n## Questions\n\n${FAQ.map(([q, a]) => `### ${q}\n\n${a}`).join('\n\n')}\n\n## Integrations (${N})\n\n${CATEGORIES.map(([name, ids]) => `- ${name}: ${ids.map((id) => by.get(id)?.name).filter(Boolean).join(', ')}`).join('\n')}\n\n## Links\n\n- [Source](https://github.com/sourpatchdad/patchboard)\n- [Tour](https://github.com/sourpatchdad/patchboard/blob/main/docs/TOUR.md)\n- [Integrations and how to connect each](https://github.com/sourpatchdad/patchboard/blob/main/docs/INTEGRATIONS.md)\n- [Configuration](https://github.com/sourpatchdad/patchboard/blob/main/docs/CONFIGURATION.md)\n- [Security](https://github.com/sourpatchdad/patchboard/blob/main/SECURITY.md)\n- [Changelog](https://github.com/sourpatchdad/patchboard/blob/main/CHANGELOG.md)\n`);
writeFileSync(`${OUT}/404.html`, `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Page not found: Patchboard</title><link rel="icon" href="/favicon.png"><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0d0c0b;color:#e8e7e4;font:17px/1.55 system-ui,sans-serif;text-align:center}h1{font-size:28px;margin:0 0 8px;color:#f8f7f5}a{color:#6ea8fe}</style></head><body><main><h1>This page does not exist.</h1><p><a href="/">Go to patchboard.run</a></p></main></body></html>`);
// The parts every page shares. Assets sit beside each page, so the paths stay relative.
const headOf = ({ path, title, desc, social, ld }) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<meta name="description" content="${desc}"><meta name="robots" content="index,follow,max-image-preview:large"><meta name="theme-color" content="#0d0c0b"><meta name="author" content="Patchboard">
<link rel="canonical" href="https://patchboard.run${path}"><meta property="og:type" content="website"><meta property="og:site_name" content="Patchboard"><meta property="og:title" content="${social.title}"><meta property="og:description" content="${social.desc}"><meta property="og:image" content="https://patchboard.run/${social.image}"><meta property="og:image:width" content="1280"><meta property="og:image:height" content="640"><meta property="og:image:alt" content="${social.alt}"><meta property="og:url" content="https://patchboard.run${path}"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${social.title}"><meta name="twitter:description" content="${social.desc}"><meta name="twitter:image" content="https://patchboard.run/${social.image}"><script type="application/ld+json">${ld}</script><link rel="icon" href="favicon.png" media="(prefers-color-scheme: dark)"><link rel="icon" href="favicon-light.png" media="(prefers-color-scheme: light)"><link rel="apple-touch-icon" href="icon-512.png"><link rel="preload" href="fonts/geist.woff2" as="font" type="font/woff2" crossorigin><style>${readFileSync('site/site.css', 'utf8')}</style><script>document.documentElement.className='js'</script></head><body>
<a class="skip" href="#main">Skip to the page</a><header class="top"><a class="brand" href="/">${MARK}<span>Patchboard</span></a><nav><a href="${path === '/' ? '' : '/'}#integrations">Integrations</a><a href="https://github.com/sourpatchdad/patchboard#docs">Docs</a><a class="ghlink" href="https://github.com/sourpatchdad/patchboard">${GH}GitHub${starChip}</a><a class="navbtn" href="#install">Install</a></nav></header>
`;
const FOOTER = `<footer>${MARK}<p>Patchboard ${VERSION}. Free and open source under AGPL-3.0.</p><p class="foot-links"><a href="/docker">Docker</a><a href="/#integrations">Integrations</a><a href="https://github.com/sourpatchdad/patchboard#docs">Docs</a><a href="https://github.com/sourpatchdad/patchboard/discussions">Discussions</a><a href="https://github.com/sourpatchdad/patchboard/releases">Releases</a><a href="https://github.com/sponsors/sourpatchdad">Sponsor</a><a href="https://github.com/sourpatchdad/patchboard">GitHub</a></p></footer>`;
// The header's Install fills in once the hero's own buttons scroll away; Copy puts a command block on the clipboard.
const COMMON_JS = `new IntersectionObserver(([e])=>document.querySelector('.top').classList.toggle('past',!e.isIntersecting&&e.boundingClientRect.top<0)).observe(document.querySelector('.hero .cta'));
for(const b of document.querySelectorAll('.copy'))b.onclick=async()=>{const c=b.closest('.run').querySelector('pre code');const s=document.querySelector('.said');try{await navigator.clipboard.writeText(c.textContent);b.textContent='Copied';s.textContent='Copied';}catch{getSelection().selectAllChildren(c);b.textContent='Press Ctrl-C or ⌘C';}setTimeout(()=>{b.textContent='Copy';s.textContent='';},1800);};`;
const RUNS = `<div class="runs"><div class="run"><div class="runhead"><h3>Run a local demo</h3><button class="copy" type="button" aria-label="Copy the demo command">Copy</button></div><p>Nothing is saved. Ctrl-C stops it. The same demo runs at <a href="https://demo.patchboard.run">demo.patchboard.run</a>.</p><div class="code"><pre><code>docker run --rm -p 3200:3200 -e DEMO=1 ghcr.io/sourpatchdad/patchboard:latest</code></pre></div></div><div class="run"><div class="runhead"><h3>Install with Docker Compose</h3><button class="copy" type="button" aria-label="Copy the install commands">Copy</button></div><p>Your settings stay in a <code>data</code> folder next to the compose file.</p><div class="code"><pre><code>mkdir patchboard &amp;&amp; cd patchboard
curl -fsSL https://raw.githubusercontent.com/sourpatchdad/patchboard/main/examples/docker-compose.yml -o docker-compose.yml
docker compose up -d</code></pre></div></div></div>`;
const html = `${headOf({ path: '/', title: 'Patchboard: self-hosted homelab dashboard for Docker', desc: DESC, social: { title: 'Patchboard: the self-hosted dashboard that tells you what’s broken', desc: 'Free and open source. It reads Docker, finds your apps and puts a stopped container, a full pool or a stuck download at the top.', image: 'social-preview.png', alt: 'Patchboard, the dashboard that tells you what is broken' }, ld: LD })}<main id="main">
<section class="hero"><h1>The dashboard that tells you what’s broken.</h1><p class="lede">Patchboard is a free, self-hosted dashboard for a homelab or home server. It reads Docker, finds your apps, and puts a stopped container, a full pool or a stuck download at the top, one click from the fix.</p><p class="cta"><a class="btn solid" href="#install">Install</a><a class="btn" href="https://demo.patchboard.run">Try the demo</a></p><p class="note">Free and open source. No account, no telemetry.</p><figure class="shot"><picture><source media="(max-width: 760px)" srcset="img/phone-home.webp" ${wh('phone-home.webp')}><img src="img/home.webp" ${wh('home.webp')} fetchpriority="high" alt="Patchboard's Home page: what needs you, the server, apps, what is playing, this week's releases"></picture><img class="callout" src="img/needs-you.webp" ${wh('needs-you.webp')} alt="The card at the top of Home, enlarged: 8 things need you. unpackerr is not running, with Start beside it. The garage camera is offline. Storage is 87% full."></figure><p class="tour"><a class="link" href="https://github.com/sourpatchdad/patchboard/blob/main/docs/TOUR.md">Take the full tour</a></p></section>
<section class="moment" aria-label="${N} integrations on one page"><div class="stage"><div class="float">${float}</div><div class="say"><p class="a">A home server means thirty open tabs.</p><div class="b"><p><b>${N}</b> integrations on one page.</p><figure class="rack"><img src="img/home.webp" alt="Home, with every app in one grid" ${wh('home.webp')}></figure></div></div></div></section>
${feature('container', 'phone-container', 'Each problem opens on its fix.', 'A stopped container has Start beside it on Home. Its own page shows when it stopped, its last log lines and the notes you keep on it, so you read what happened before you act. <a href="/docker">How Patchboard works with Docker</a>', 'The page for one container: its state, its last log lines and its notes')}
${feature('stacks-updates', 'phone-stacks', 'Update every container from one button.', 'Press and hold Update all and each waiting container updates in turn. Patchboard rolls back any container that comes back unhealthy and sends you one message when the run ends.', 'The Stacks page, showing the containers with an image update waiting', 1, 1)}
${feature('server', 'phone-server', 'Disks, pools and temperatures on one page.', 'TrueNAS, Unraid, Synology, QNAP and Proxmox report to the Server page. When a drive runs hot or a pool fills up, Home says so in one line at the top.', 'The Server page: pools, disks and their temperatures')}
${feature('upcoming', 'phone-upcoming', 'Media, downloads and the week ahead.', 'You see what is playing on Plex, Jellyfin or Emby, what Sonarr and Radarr expect this week, and which downloads are stuck.', 'The Upcoming page: this week\'s episodes and films by day', 1)}
<section class="feat phone flip"><div><h2>An app on your home screen.</h2><p>Add Patchboard to an iPhone or Android home screen and it opens like an app. It has its own layout for a small screen and sends alerts through ntfy, Gotify, Pushover, Discord or email.</p></div><figure><picture><source media="(max-width: 760px)" srcset="img/phone-weather.webp" ${wh('phone-weather.webp')}><img src="img/phone-home.webp" alt="Patchboard on a phone" loading="lazy" ${wh('phone-home.webp')}></picture></figure></section>
<section class="feat"><div><h2>A wall tablet or an e-ink panel.</h2><p>Open Patchboard on an old tablet and it becomes a wall display: the clock, the weather and what needs you. An e-ink panel gets its own page in black and white.</p></div><figure class="pair"><img src="img/wall-clock.webp" alt="A wall display: a large clock, the weather and what needs you" loading="lazy" ${wh('wall-clock.webp')}><img class="ink" src="img/panel.png" alt="The e-ink page in black and white" loading="lazy" ${wh('panel.png')}></figure></section>
<section id="integrations" class="ints"><div class="ints-head"><div><h2>${N} integrations</h2><p class="lede">You turn each one on with an address and a key. There is no YAML to write.</p><input class="find" type="search" placeholder="Find an integration" aria-label="Find an integration"><a class="skip past" href="#open">Skip the list</a><p class="count" role="status"></p></div>${flow}</div><p class="none" role="status" hidden>Nothing matches that. Try the app’s name, or <a href="https://github.com/sourpatchdad/patchboard/issues/new/choose">ask for it on GitHub</a>.</p>${cats}<button class="more btn" type="button">Show all ${N} integrations</button></section>
<section id="open" class="open"><h2>The whole thing is open source.</h2><p class="lede">The license is AGPL-3.0 and the code is on GitHub. Patchboard asks for no account, sends no data home and has no paid version.</p>
<dl class="stats"><div><dt>${releases}</dt><dd>releases</dd></div><div><dt>${tests}</dt><dd>tests on every change</dd></div><div><dt>${languages}</dt><dd>languages</dd></div></dl>
<p class="cta"><a class="btn" href="https://github.com/sourpatchdad/patchboard">${GH}Patchboard on GitHub${starChip}</a><a class="link" href="https://github.com/sourpatchdad/patchboard/blob/main/.github/CONTRIBUTING.md">Contributing</a><a class="link" href="https://github.com/sourpatchdad/patchboard/blob/main/CHANGELOG.md">Changelog</a><a class="link" href="https://github.com/sponsors/sourpatchdad">Sponsor</a></p></section>
<section id="install" class="install"><h2>Install Patchboard</h2><p class="lede">Patchboard runs as one container.</p>${RUNS}<p class="after">Then open <code>http://your-server:3200</code>. It needs Docker with Compose. Sign-in is off until you set a password in Settings. Patchboard uses the Docker socket to read your containers and to start, stop and update them. <a href="https://github.com/sourpatchdad/patchboard/blob/main/SECURITY.md">SECURITY.md</a> lists what it can touch and how to narrow it with a socket proxy.</p><p><a class="btn" href="https://github.com/sourpatchdad/patchboard#install">Read the install guide</a></p></section>
<section id="questions" class="faq"><h2>Questions</h2><div class="qs">${faq}</div></section>
<p class="said" role="status"></p></main>
${FOOTER}
<script>
const m=document.querySelector('.moment'),still=matchMedia('(prefers-reduced-motion: reduce)');
function tick(){const r=m.getBoundingClientRect(),p=still.matches?1:Math.min(1,Math.max(0,-r.top/(r.height-innerHeight)));m.style.setProperty('--p',p.toFixed(3));}
${COMMON_JS}
addEventListener('scroll',tick,{passive:true});addEventListener('resize',tick);tick();
const find=document.querySelector('.find'),none=document.querySelector('.none'),count=document.querySelector('.count');
const plain=(x)=>x.toLowerCase().replace(/[^a-z0-9]/g,''),words=(x)=>x.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);for(const li of document.querySelectorAll('.cat li')){li.w=words(li.dataset.k);li.n=plain(li.querySelector('b').textContent);}const ints=document.querySelector('.ints');document.querySelector('.more').onclick=()=>{ints.classList.add('all');};find.oninput=()=>{const q=plain(find.value),qs=words(find.value);if(q)ints.classList.add('all');let any=false,all=0;for(const c of document.querySelectorAll('.cat')){let n=0;for(const li of c.querySelectorAll('li')){const hit=!q||li.n.includes(q)||qs.every((a)=>li.w.some((b)=>b.startsWith(a)));li.hidden=!hit;if(hit)n++;}c.hidden=!n;all+=n;if(n)any=true;}none.hidden=any;count.textContent=q&&any?all+' of '+${N}:'';};
</script></body></html>`;
writeFileSync(`${OUT}/index.html`, html);
// /docker: the same product, for someone who searched for a Docker dashboard.
const DOCKER_DESC = 'Patchboard is a free, self-hosted Docker dashboard. It lists your containers by compose stack, puts a stopped one at the top with its exit code and logs, and updates containers with rollback.';
const DEMO_STOPPED = 'https://demo.patchboard.run/c/unpackerr';
const DOCKER_FAQ = [
  ['Does Patchboard show my containers’ environment variables?', 'No. Docker’s inspect data includes each container’s environment variables. Patchboard reads it on the server and leaves the variables out of what it sends to your browser. In log lines and health check output, it masks the API keys, tokens and passwords it recognizes before your browser sees them.'],
  ['Can I stop Patchboard from changing my containers?', 'Yes. READ_ONLY=1 refuses every change and hides the controls. For a limit Docker itself enforces, give Patchboard a socket proxy with POST=0, as examples/hardened.yml does.'],
  ['Does Patchboard update itself?', 'Yes, when it has the Docker socket. It pulls its new image and starts a short-lived helper that recreates Patchboard and then removes itself. Behind a socket proxy it skips its own update.'],
];
const DOCKER_LD = JSON.stringify({ '@context': 'https://schema.org', '@graph': [
  { '@type': 'WebPage', '@id': 'https://patchboard.run/docker#page', url: 'https://patchboard.run/docker', name: 'Docker dashboard for your homelab', description: DOCKER_DESC, isPartOf: { '@id': 'https://patchboard.run/#site' }, about: { '@id': 'https://patchboard.run/#app' }, primaryImageOfPage: { '@type': 'ImageObject', url: 'https://patchboard.run/img/container.webp' } },
  { '@type': 'FAQPage', mainEntity: DOCKER_FAQ.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) },
] }).replace(/</g, '\\u003c');
const GHB = 'https://github.com/sourpatchdad/patchboard/blob/main';
const docker = `${headOf({ path: '/docker', title: 'Docker dashboard for your homelab | Patchboard', desc: DOCKER_DESC, social: { title: 'A Docker dashboard that shows you what stopped, and why', desc: 'Patchboard lists your containers by compose stack, puts a stopped one at the top with its exit code and logs, and updates containers with rollback.', image: 'social-docker.png', alt: 'Patchboard’s page for a stopped container: its exit code, restarts and runbook' }, ld: DOCKER_LD })}<main id="main" class="page">
<section class="hero"><h1>A Docker dashboard that shows you what stopped, and why.</h1><p class="lede">Patchboard reads the Docker socket and lists every container by compose stack, with the ones in trouble first. A stopped container shows on Home with Start beside it, and its own page has the exit code, the logs and your notes for fixing it.</p><p class="cta"><a class="btn solid" href="#install">Install</a><a class="btn" href="${DEMO_STOPPED}">Try the demo</a></p><p class="note">Free and open source. Runs as one container.</p><figure class="crop"><picture><source media="(max-width: 760px)" srcset="img/phone-container.webp" ${wh('phone-container.webp')}><img src="img/container.webp" alt="The page for a stopped container: stopped two hours ago with exit code 1, restarted three times, its days down, and the runbook section for it" fetchpriority="high" ${wh('container.webp')}></picture></figure></section>
<section class="prose"><h2>What a container’s page shows</h2><p>The page for a stopped container says when it stopped, with which exit code, and how many times Docker restarted it. A row of squares marks the days it was down in the weeks Patchboard has watched it. Below that are its logs, live and stamped in your time zone, with the keys, tokens and passwords it recognizes masked on the server before your browser sees them.</p><p>If you keep a runbook, the section for that app shows on the same page. A runbook is a Markdown file of your own with one heading per app, where you write down what fixed it last time. Start, Restart and Update sit at the top of the page. <a href="${DEMO_STOPPED}">Open unpackerr in the demo</a> to see one.</p></section>
<section class="prose"><h2>What each container is using</h2><p>A running container’s page shows its CPU, as a share of the machine it runs on, and its memory, each with a line for the last 24 hours and its peak. Stacks sorts your compose projects and their containers by busiest CPU or most memory, so the one using the most is at the top.</p></section>
<section class="split"><div><h2>It finds your containers on its own.</h2><p>Patchboard lists every container Docker reports, grouped by compose project, with no file to keep in step. On a fresh install, Home offers to add each running container as an app, grouped the same way.</p><p>To keep an app’s entry with the app, give it labels in its own compose file. Homepage’s labels work as they are.</p></div><pre><code>labels:
  patchboard.name: Sonarr
  patchboard.group: Media
  patchboard.href: http://nas.lan:8989
  patchboard.icon: sonarr.png</code></pre></section>
${feature('stacks-updates', 'phone-stacks', 'Updates that put the old image back.', 'Stacks lists each container with a newer image waiting, and its page shows the release notes since the version you run, with security fixes and breaking changes marked. Update pulls the image and recreates the container from your compose file. If it isn’t running within two minutes, fails its own health check, or its address stops answering, Patchboard puts the previous image back. That undoes the image only: whatever the new version wrote to its volumes stays, a database migration included. Updates need your compose folder mounted, and Patchboard leaves TrueNAS apps and images you built yourself alone.', 'Stacks, with the containers that have an image update waiting', 1, 1)}
<section class="split flip"><div><h2>Containers on your other machines</h2><p>Run a Docker socket proxy on each other machine and list them in <code>DOCKER_HOSTS</code>, separated by commas. Its containers join Stacks, alerts, history and logs, named like pihole@pi, and you can start, stop and restart them. Updates stay with the machine Patchboard runs on.</p></div><pre><code>DOCKER_HOSTS=pi=tcp://pi.lan:2375</code></pre></section>
<section class="prose"><h2>How much of Docker it can touch</h2><p>The Docker socket gives root on the host, and mounting it read-only does not change that. A socket proxy in front of it limits Patchboard to the parts of the Docker API you allow.</p><table class="need"><thead><tr><th scope="col">To let Patchboard</th><th scope="col">Its socket proxy needs</th></tr></thead><tbody><tr><th scope="row">Watch containers and read their logs</th><td><code>CONTAINERS</code>, <code>IMAGES</code>, <code>EVENTS</code>, <code>INFO</code> and <code>NETWORKS</code>, with <code>POST=0</code></td></tr><tr><th scope="row">Start, stop and restart them</th><td>The same, plus <code>POST=1</code>, <code>ALLOW_START</code>, <code>ALLOW_STOP</code> and <code>ALLOW_RESTARTS</code></td></tr><tr><th scope="row">Update them and roll back</th><td>Image pulls and container creation, which comes close to full access, and the compose folder mounted read-only</td></tr></tbody></table><p><code>READ_ONLY=1</code> turns every change off for everyone. <a href="${GHB}/examples/hardened.yml">examples/hardened.yml</a> puts the watching row together with a read-only proxy, read-only mode, an unprivileged user and a read-only root filesystem. <a href="${GHB}/SECURITY.md">SECURITY.md</a> explains each line.</p></section>
<section id="install" class="install"><h2>Install Patchboard</h2><p class="lede">It runs as one container next to the ones it watches.</p>${RUNS}<p class="after">Then open <code>http://your-server:3200</code>. The compose file mounts the Docker socket. To start behind a socket proxy instead, use <a href="${GHB}/examples/hardened.yml">examples/hardened.yml</a>.</p><p><a class="btn" href="/">See everything else Patchboard does</a></p></section>
<section id="questions" class="faq"><h2>Questions</h2><div class="qs">${DOCKER_FAQ.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join('')}</div></section>
<p class="said" role="status"></p></main>
${FOOTER}
<script>
${COMMON_JS}
</script></body></html>`;
writeFileSync(`${OUT}/docker.html`, docker);
if (CHECK) {
  const wrong = [];
  if (!html.includes(`<h2>${N} integrations</h2>`)) wrong.push('the integrations heading does not carry the count');
  for (const i of INTEGRATIONS) if (!html.includes(`<b>${esc(i.name)}</b>`)) wrong.push(`${i.name} is not on the page`);
  const intDoc = readFileSync('docs/INTEGRATIONS.md', 'utf8');
  for (const i of INTEGRATIONS) if (!intDoc.includes(`<a id="${i.id}"></a>`)) wrong.push(`docs/INTEGRATIONS.md has no anchor for ${i.id}`);
  for (const [label, n] of [['releases', releases], ['tests', tests], ['languages', languages]]) if (!(n > 0)) wrong.push(`no ${label} counted`);
  for (const [name, page, desc] of [['/', html, DESC], ['/docker', docker, DOCKER_DESC]]) {
    if (/href="#"/.test(page)) wrong.push(`${name}: a link goes nowhere`);
    for (const m of page.matchAll(/href="#([\w-]+)"/g)) if (!page.includes(`id="${m[1]}"`)) wrong.push(`${name}: #${m[1]} points at nothing on the page`);
    for (const m of page.matchAll(/href="\/([\w-]+)(#[\w-]+)?"/g)) if (!existsSync(`${OUT}/${m[1]}.html`)) wrong.push(`${name}: /${m[1]} is not a page`);
    for (const m of page.matchAll(/href="\/#([\w-]+)"/g)) if (!html.includes(`id="${m[1]}"`)) wrong.push(`${name}: /#${m[1]} points at nothing on Home`);
    try { JSON.parse(page.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)[1]); } catch { wrong.push(`${name}: the structured data does not parse`); }
    if (!/<title>[^<]{30,70}<\/title>/.test(page)) wrong.push(`${name}: the title is not 30 to 70 characters`);
    if (desc.length > 220) wrong.push(`${name}: the description is over 220 characters`);
    if ((page.match(/<h1[ >]/g) ?? []).length !== 1) wrong.push(`${name}: not exactly one h1`);
  }
  // Each Copy button takes the commands in its own block, not a word from the sentence above them.
  for (const run of (html + docker).split('<div class="run">').slice(1)) if (!/<pre><code>(docker|mkdir) /.test(run)) wrong.push('a Copy button has no command block to copy');
  if (!html.includes("querySelector('pre code')")) wrong.push('Copy does not read the command block');
  if (wrong.length) { console.error(wrong.join('\n')); process.exit(1); }
  console.log(`site: ${N} integrations, ${releases} releases, ${tests} tests, ${languages} languages; every integration is on the page.`);
} else console.log('icons', Object.keys(have).length, 'glyphs', Object.keys(GLYPH).length, 'of', N);
