import { strict as assert } from 'node:assert';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

// A public demo starts over in place: server/start.ts stays up, and on the
// schedule stops its demo server, empties the data folder and starts a fresh
// one. Windows can't send the SIGTERM that lets it stop its child, so these
// run on Linux (CI and the image).
const skip = process.platform === 'win32' && 'Windows has no SIGTERM to send';

const run = (dir: string, port: number, minutes: string) => {
  const proc = spawn(process.execPath, ['server/start.ts'], { env: { ...process.env, DEMO: '1', DEMO_RESET_MINUTES: minutes, DATA_DIR: dir, PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  proc.stdout!.on('data', (d) => (out += String(d)));
  return { proc, log: () => out };
};

const until = async (ok: () => boolean | Promise<boolean>, ms: number) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if (await ok()) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
};

const stop = async (proc: ChildProcess) => {
  const gone = new Promise<number | null>((r) => proc.once('exit', (code) => r(code)));
  proc.kill('SIGTERM');
  const code = await Promise.race([gone, new Promise<'hung'>((r) => setTimeout(() => r('hung'), 8000))]);
  if (code === 'hung') proc.kill('SIGKILL');
  return code;
};

test('a demo resets twice in place, emptying only its own data folder', { skip }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pb-reset-'));
  const port = 3280 + Math.floor(Math.random() * 5);
  const { proc, log } = run(dir, port, '0.25');
  try {
    const started = async () => ((await (await fetch(`http://127.0.0.1:${port}/api/snapshot`)).json()) as { demoStarted?: number }).demoStarted;
    let first: number | undefined;
    assert.ok(await until(async () => !!(first = await started()), 30_000), 'the demo answers');
    assert.ok(existsSync(join(dir, '.patchboard-demo')), 'the demo marks the empty folder as its own');
    writeFileSync(join(dir, 'visitor.txt'), 'a change');
    for (const n of [1, 2]) {
      assert.ok(await until(() => log().includes(`scheduled reset ${n} done`), 40_000), `reset ${n} runs`);
      let next: number | undefined;
      assert.ok(await until(async () => (next = await started()) !== first, 30_000), `reset ${n} starts a fresh server`);
      first = next;
      assert.ok(!existsSync(join(dir, 'visitor.txt')), `reset ${n} empties the folder`);
      assert.ok(existsSync(join(dir, '.patchboard-demo')), `reset ${n} keeps the mark`);
      writeFileSync(join(dir, 'visitor.txt'), 'a change');
    }
    assert.doesNotMatch(log(), /stopped unexpectedly/);
  } finally {
    assert.equal(await stop(proc), 0);
  }
});

test('a demo pointed at data it did not write never resets or deletes it', { skip }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pb-reset-'));
  writeFileSync(join(dir, 'patchboard.db.real'), 'keep');
  const port = 3285 + Math.floor(Math.random() * 5);
  const { proc, log } = run(dir, port, '0.05');
  try {
    assert.ok(await until(() => log().includes('listening'), 20_000), 'the demo answers');
    await new Promise((r) => setTimeout(r, 7000));
    assert.ok(existsSync(join(dir, 'patchboard.db.real')));
    assert.match(log(), /did not write/);
    assert.doesNotMatch(log(), /scheduled reset/);
  } finally {
    await stop(proc);
  }
});

test('a server that is not a demo takes a demo’s mark off its folder', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pb-reset-'));
  writeFileSync(join(dir, '.patchboard-demo'), 'old');
  const port = 3275 + Math.floor(Math.random() * 5);
  const proc = spawn(process.execPath, ['server/start.ts'], { env: { ...process.env, DEMO: '', DEMO_RESET_MINUTES: '', DATA_DIR: dir, PORT: String(port) }, stdio: 'ignore' });
  try {
    assert.ok(await until(async () => (await fetch(`http://127.0.0.1:${port}/healthz`)).ok, 30_000), 'the server answers');
    assert.ok(!existsSync(join(dir, '.patchboard-demo')));
  } finally {
    proc.kill('SIGKILL');
  }
});
