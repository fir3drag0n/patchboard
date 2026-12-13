// Wall boards, as a household tablet shows them, against an isolated demo
// database: every wall layout at three landscape and three upright tablet
// sizes, in English, German at the large text size and Dutch. On each it
// looks for words that run into other words and text that spills out of its
// card. Pictures under their captions (cameras, the car, the weather chart)
// are meant to sit there and are left out; text hidden for screen readers
// too. Screenshots of a failing view go to the folder in WALL_SHOTS, if set.
//
// Upright tablets are here because the site's wall screenshots found the sun
// and moon card drawing the moon over its own times on one.
//
// `--only=wall-clock` checks one layout.

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { STARTERS } from '../shared/board.ts';

const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7);
const shots = process.env.WALL_SHOTS;
const WALLS = STARTERS.filter((s) => s.id.startsWith('wall-')).map((s) => s.id);
const SIZES = [[960, 600], [1280, 800], [1920, 1080], [768, 1024], [800, 1280], [600, 960]];
const LOOKS = [{ lang: 'en', density: 'comfortable' }, { lang: 'de', density: 'large' }, { lang: 'nl', density: 'comfortable' }];

const dir = mkdtempSync(join(tmpdir(), 'pb-wall-check-'));
const PORT = 3295;
const base = `http://localhost:${PORT}`;
const server = spawn(process.execPath, ['server/index.ts'], { env: { ...process.env, DEMO: '1', DATA_DIR: dir, PORT: String(PORT) }, stdio: 'ignore' });
const H = { 'Content-Type': 'application/json', 'X-Patchboard': 'action' };

// In the page: each filled card's words that collide or leave the card.
function inspect() {
  const bad = [];
  const shown = (e) => {
    if (e.closest('.sr-only')) return false;
    // Kept for screen readers only, the way .sr-only does it.
    for (let a = e; a; a = a.parentElement) if (getComputedStyle(a).clipPath === 'inset(50%)') return false;
    const s = getComputedStyle(e);
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05 && e.getClientRects().length > 0;
  };
  const label = (e) => (e.textContent || '').trim().slice(0, 28);
  for (const cell of document.querySelectorAll('main .cell[data-filled]')) {
    if (!shown(cell)) continue;
    const box = cell.getBoundingClientRect();
    const name = cell.dataset.type;
    const words = [...cell.querySelectorAll('*')]
      .filter((e) => shown(e) && !e.closest('svg') && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()))
      .map((e) => {
        const range = document.createRange();
        range.selectNodeContents(e);
        const rs = [...range.getClientRects()].filter((r) => r.width > 1 && r.height > 1);
        if (!rs.length) return null;
        return { e, l: Math.min(...rs.map((r) => r.left)), r: Math.max(...rs.map((r) => r.right)), t: Math.min(...rs.map((r) => r.top)), b: Math.max(...rs.map((r) => r.bottom)) };
      })
      .filter(Boolean);
    for (const w of words) {
      // Cut off on purpose (an ellipsis, a list that scrolls) is not a spill.
      let held = false;
      for (let a = w.e.parentElement; a && a !== cell; a = a.parentElement) {
        const s = getComputedStyle(a);
        if (s.overflow !== 'visible' || s.textOverflow === 'ellipsis') {
          held = true;
          break;
        }
      }
      if (!held && (w.r > box.right + 2 || w.l < box.left - 2 || w.b > box.bottom + 2)) bad.push(`${name}: "${label(w.e)}" leaves its card`);
    }
    for (let i = 0; i < words.length; i++) {
      for (let j = i + 1; j < words.length; j++) {
        const a = words[i];
        const c = words[j];
        if (a.e.contains(c.e) || c.e.contains(a.e)) continue;
        const across = Math.min(a.r, c.r) - Math.max(a.l, c.l);
        const down = Math.min(a.b, c.b) - Math.max(a.t, c.t);
        // Large type has tall line boxes that touch without the letters meeting: half a line counts.
        if (across > 4 && down > 0.5 * Math.min(a.b - a.t, c.b - c.t)) bad.push(`${name}: "${label(a.e)}" runs into "${label(c.e)}"`);
      }
    }
  }
  if (document.documentElement.scrollWidth > innerWidth) bad.push('the page scrolls sideways');
  return [...new Set(bad)];
}

let browser;
let failed = 0;
try {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(`${base}/api/snapshot`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  const made = {};
  for (const id of WALLS) {
    const st = STARTERS.find((s) => s.id === id);
    const res = await fetch(`${base}/api/boards`, { method: 'POST', headers: H, body: JSON.stringify({ ...st.board, name: st.name }) });
    made[id] = (await res.json()).id;
  }
  const { path: link } = await (await fetch(`${base}/api/household`, { method: 'POST', headers: H, body: JSON.stringify({ name: 'Wall check' }) })).json();
  const device = (await (await fetch(`${base}/api/household`)).json()).find((d) => d.name === 'Wall check').id;
  for (const options of [{ channel: 'chrome' }, { executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' }, {}]) {
    try {
      browser = await chromium.launch(options);
      break;
    } catch {}
  }
  for (const look of LOOKS) {
    await fetch(`${base}/api/household/${device}`, { method: 'PUT', headers: H, body: JSON.stringify({ opens: `/b/${made[WALLS[0]]}`, pages: WALLS.slice(1).map((id) => `/b/${made[id]}`), look }) });
    for (const [w, h] of SIZES) {
      const context = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: 'dark', hasTouch: true });
      const page = await context.newPage();
      await page.goto(base + link);
      await page.waitForTimeout(3000);
      // A household device goes back to the page it opens on when sent anywhere else,
      // so each layout is reached the way a person does: the next page, by arrow key.
      for (const id of WALLS) {
        if (!only || only === id) {
          const bad = await page.evaluate(inspect);
          if (bad.length) {
            failed++;
            console.error(`${id} at ${w}x${h}, ${look.lang} ${look.density}:\n  ${bad.slice(0, 6).join('\n  ')}`);
            if (shots) await page.screenshot({ path: join(shots, `wall-${look.lang}-${w}x${h}-${id}.png`) });
          }
        }
        await page.keyboard.press('ArrowRight');
        await page.waitForTimeout(1500);
      }
      await context.close();
    }
  }
} finally {
  await browser?.close();
  server.kill();
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {}
}
if (failed) {
  console.error(`${failed} wall views have words that collide or leave their card.`);
  process.exit(1);
}
console.log(`Wall boards fit: ${WALLS.length} layouts at ${SIZES.length} sizes in ${LOOKS.length} looks.`);
