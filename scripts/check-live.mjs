// Runs an adapter against the real app, in throwaway containers on this
// machine. Fixtures prove the mapping; this proves the app still answers the
// request, which is what breaks when an app retires an API version.
//
//   node scripts/check-live.mjs paperless          start, check, remove
//   node scripts/check-live.mjs paperless --keep   leave it running to look at
//   node scripts/check-live.mjs                    every app in scripts/live/
//
// Needs Docker. Each app is two files in scripts/live/: <name>.yml, a compose
// file whose ports bind to 127.0.0.1, and <name>.mjs, which exports `targets`
// ({ name, url }), `ready(target)` and `check(target, tools)`. `check` fills
// the app with known data, calls the adapter and asserts what it reads. The
// tools: `until(test, what, seconds)` waits for something to become true,
// `withSettings(values, fn)` runs fn with those settings in place of saved
// ones (so an adapter factory reads them), and `exec(service, ...command)`
// runs a command in one of the app's containers and returns what it printed.
// Not part of CI: the images are large and the answer depends on what the
// app's authors published today. Run it when you touch an adapter it covers.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { withConfig } from '../server/config.ts';

const here = join(dirname(fileURLToPath(import.meta.url)), 'live');
const args = process.argv.slice(2);
const keep = args.includes('--keep');
const known = readdirSync(here).filter((f) => f.endsWith('.yml')).map((f) => f.slice(0, -4)).sort();
const names = args.filter((a) => !a.startsWith('--'));
const wanted = names.length ? names : known;

const unknown = wanted.filter((n) => !known.includes(n) || !existsSync(join(here, `${n}.mjs`)));
if (unknown.length || !wanted.length) {
  console.error(`No live check for: ${unknown.join(', ') || '(none given)'}. There is one for: ${known.join(', ') || 'nothing yet'}.`);
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Asks every two seconds until `test` says yes, or fails after `seconds` saying what never happened. */
async function until(test, what, seconds = 120) {
  const end = Date.now() + seconds * 1000;
  let last = '';
  for (;;) {
    try {
      if (await test()) return;
    } catch (err) {
      last = err.message;
    }
    if (Date.now() > end) throw new Error(`Waited ${seconds}s and never saw: ${what}${last ? ` (${last})` : ''}`);
    await sleep(2000);
  }
}

function compose(name, ...rest) {
  const res = spawnSync('docker', ['compose', '-p', `patchboard-live-${name}`, '-f', join(here, `${name}.yml`), ...rest], { stdio: ['ignore', 'inherit', 'inherit'] });
  if (res.error) throw new Error(`Docker did not run: ${res.error.message}`);
  return res.status ?? 1;
}

/** A command inside one of the app's containers: what it printed, or an error with its complaint. */
function execIn(name, service, ...command) {
  const res = spawnSync('docker', ['compose', '-p', `patchboard-live-${name}`, '-f', join(here, `${name}.yml`), 'exec', '-T', service, ...command], { encoding: 'utf8' });
  if (res.error) throw new Error(`Docker did not run: ${res.error.message}`);
  if (res.status !== 0) throw new Error(`${command[0]} in ${service} exited ${res.status}: ${(res.stderr || res.stdout).trim().slice(0, 300)}`);
  return res.stdout;
}

let failed = 0;
for (const name of wanted) {
  const app = await import(pathToFileURL(join(here, `${name}.mjs`)).href);
  const tools = { until, withSettings: withConfig, exec: (service, ...command) => execIn(name, service, ...command) };
  console.log(`\n== ${name}`);
  // Always from empty, so a check asserts exact counts.
  compose(name, 'down', '--volumes', '--remove-orphans');
  try {
    if (compose(name, 'up', '--detach', '--quiet-pull') !== 0) throw new Error('docker compose up failed');
    for (const target of app.targets) {
      try {
        await until(() => app.ready(target), `${target.name} answering`, 240);
        console.log(`ok    ${target.name}: ${await app.check(target, tools)}`);
      } catch (err) {
        failed++;
        console.log(`FAIL  ${target.name}: ${err.message}`);
      }
    }
  } catch (err) {
    failed++;
    console.log(`FAIL  ${name}: ${err.message}`);
  } finally {
    if (keep) console.log(`Left running. Remove with: docker compose -p patchboard-live-${name} -f scripts/live/${name}.yml down --volumes`);
    else compose(name, 'down', '--volumes', '--remove-orphans');
  }
}
console.log(failed ? `\n${failed} live check${failed === 1 ? '' : 's'} failed.` : '\nEvery live check passed.');
process.exit(failed ? 1 : 0);
