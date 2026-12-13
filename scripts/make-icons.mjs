// Draws Patchboard's app icons and favicon from the mark below.
// Run: npm run icons (needs Chrome or Chromium, like npm run screenshots).
//
// The mark is a vector P drawn on a 2134 square, here moved onto
// a 300 by 334 grid of its own: an open bowl in the tile's ink and a blue
// stem that ends in a foot slanted the other way. It sits on the 512 tile
// where he drew it, centered by its box and 64% of the tile wide. Dark and
// light share the geometry; only the tile and the ink change. Mono is for
// e-ink and comes in two: black on white for a light phone, white on black
// for a dark one, the tab a quiet gray instead of blue. At full size the mark
// reaches past the circle some Android launchers crop a maskable icon to, so
// the maskable files draw it at 82.5%, inside that circle.

import { writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const BOWL = 'M12.962 0l171.963 0c63.128 0 115.075 51.946 115.075 115.075c0 63.128-51.946 115.075-115.075 115.075l-108.882 0l-76.044-40.038l0-27.94l184.926 0c25.836 0 47.096-21.26 47.096-47.096c0-25.836-21.26-47.096-47.096-47.096l-171.963 0c-9.678 0-12.962-3.284-12.962-12.962l0-42.055c0-9.678 3.284-12.962 12.962-12.962Z';
// The stem is drawn first and the bowl over it, so the seam follows the bowl's slant.
const TAB = 'M0 190.11l76.044 33.413l0 66.539c0 2.688-1.191 4.655-3.572 5.899l-64.983 33.966c-3.629 1.901-7.489 0.231-7.489-4.436l0-135.382Z';
/** Where the mark's own grid sits on the 512 tile. */
const PLACE = 'translate(92.776 76.082) scale(1.08762)';
const BLUE = '#3b82f6';
const TILES = {
  dark: { tile: '#0b0c0e', ink: '#f1e2cc' },
  light: { tile: '#f7f7f8', ink: '#20252d' },
  mono: { tile: '#ffffff', ink: '#000000', tab: '#b4b4b4' },
  'mono-dark': { tile: '#000000', ink: '#ffffff', tab: '#6e6e6e' },
};

/** The mark on a tile. `scale` grows it about the center; `radius` rounds the tile. */
export const iconSvg = (tone, { scale = 1, radius = 0 } = {}) => {
  const { tile, ink, tab = BLUE } = TILES[tone];
  const mark = `<g transform="${PLACE}"><path fill="${tab}" d="${TAB}"/><path fill="${ink}" d="${BOWL}"/></g>`;
  const grown = scale === 1 ? mark : `<g transform="translate(256 256) scale(${scale}) translate(-256 -256)">${mark}</g>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="${radius}" fill="${tile}"/>${grown}</svg>`;
};

/**
 * The mark alone, for a browser's tab and bookmarks bar: no tile, so it sits
 * on the bar's own color. Redrawn on a 16 pixel grid with the app icon's
 * proportions, so every straight edge lands on a pixel at 16 and 32 pixels
 * where a scaled-down app icon blurs. It stays on whole units: set half a
 * unit low to center it by eye, its edges blurred at 16 pixels.
 */
export const tabSvg = (ink) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path fill="${ink}" d="M2 1H10.5A4.5 4.5 0 0 1 10.5 10H6L2 8V7H10.5A1.5 1.5 0 0 0 10.5 4H2Z"/><path fill="${BLUE}" d="M2 8L6 10V13L2 15Z"/></svg>`;

const jobs = [
  // Home screens and the install manifest: a full square, as designed.
  ...[180, 192, 512].flatMap((size) => [
    { name: `icon-${size}.png`, svg: iconSvg('dark'), size },
    { name: `icon-light-${size}.png`, svg: iconSvg('light'), size },
    { name: `icon-mono-${size}.png`, svg: iconSvg('mono'), size },
    { name: `icon-mono-dark-${size}.png`, svg: iconSvg('mono-dark'), size },
  ]),
  // Android's maskable icons: the mark drawn smaller, so a round crop keeps all of it.
  ...['', '-light', '-mono', '-mono-dark'].map((tone) => ({ name: `icon${tone}-maskable-512.png`, svg: iconSvg(tone.slice(1) || 'dark', { scale: 0.825 }), size: 512 })),
  { name: 'favicon-mono.png', svg: iconSvg('mono', { scale: 1.04, radius: 96 }), size: 64 },
  { name: 'favicon-mono-dark.png', svg: iconSvg('mono-dark', { scale: 1.04, radius: 96 }), size: 64 },
  // The tab icon: the mark alone, in the ink that reads on the browser's
  // bar. favicon.png is for a dark browser, favicon-light.png for a light one.
  { name: 'favicon.png', svg: tabSvg(TILES.dark.ink), size: 64 },
  { name: 'favicon-light.png', svg: tabSvg(TILES.light.ink), size: 64 },
  // favicon.ico can't tell which bar it is on, so it keeps a rounded tile
  // with the mark grown: it reads at 16 pixels on either.
  ...[16, 32, 48].map((size) => ({ name: `ico-${size}`, svg: iconSvg('dark', { scale: 1.04, radius: 96 }), size })),
];

if (process.argv[1]?.endsWith('make-icons.mjs')) {
  const CHROME = process.env.CHROME_PATH ?? (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '/usr/bin/chromium');
  const browser = await chromium.launch({ executablePath: CHROME });
  const page = await browser.newPage();
  const ico = [];
  for (const { name, svg, size } of jobs) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
    const buf = await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
    if (name.startsWith('ico-')) ico.push([size, buf]);
    else writeFileSync(`web/public/${name}`, buf);
  }
  await browser.close();

  // favicon.ico, for browsers and bookmark bars that ask for it by name: PNGs inside an ICO directory.
  const header = Buffer.alloc(6 + 16 * ico.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(ico.length, 4);
  let offset = header.length;
  ico.forEach(([size, buf], i) => {
    const e = 6 + 16 * i;
    header.writeUInt8(size, e);
    header.writeUInt8(size, e + 1);
    header.writeUInt16LE(1, e + 4);
    header.writeUInt16LE(32, e + 6);
    header.writeUInt32LE(buf.length, e + 8);
    header.writeUInt32LE(offset, e + 12);
    offset += buf.length;
  });
  writeFileSync('web/public/favicon.ico', Buffer.concat([header, ...ico.map(([, buf]) => buf)]));
  console.log(`Wrote ${jobs.length - ico.length} icons and favicon.ico.`);
}
