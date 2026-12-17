import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { poolSample, recordedPool } from '../../shared/pools.ts';
import type { Pool } from '../../shared/types.ts';

const TB = 2 ** 40;
const pool = (name: string, sizeTb: number, usedTb: number): Pool => ({
  name,
  status: 'ONLINE',
  healthy: true,
  sizeBytes: sizeTb * TB,
  usedBytes: usedTb * TB,
  freeBytes: (sizeTb - usedTb) * TB,
  usedPct: (usedTb / sizeTb) * 100,
  layout: 'MIRROR',
  disks: [],
  scan: null,
});
const tank = pool('tank', 40, 30);
const fast = pool('fast', 2, 1);
const mount = { path: '/pool', usedBytes: 5 * TB, totalBytes: 10 * TB };

test('one pool: the history follows it and carries on', () => {
  assert.deepEqual(poolSample([tank], null, undefined, true), { id: 'truenas:tank', used: 30 * TB, size: 40 * TB, restart: false });
  assert.equal(poolSample([tank], null, 'truenas:tank', true)?.restart, false);
  assert.equal(recordedPool([tank], 'truenas:tank')?.name, 'tank');
});

test('two pools: the largest, whichever order TrueNAS lists them in', () => {
  assert.equal(recordedPool([fast, tank], undefined)?.name, 'tank');
  assert.equal(recordedPool([tank, fast], undefined)?.name, 'tank');
  assert.equal(poolSample([fast, tank], null, 'truenas:tank', true)?.id, 'truenas:tank');
});

test('a bigger pool added later: the history stays with the pool it has followed', () => {
  const bigger = pool('archive', 80, 10);
  const s = poolSample([tank, bigger], null, 'truenas:tank', true);
  assert.equal(s?.id, 'truenas:tank');
  assert.equal(s?.restart, false);
  assert.equal(recordedPool([bigger, tank], 'truenas:tank')?.name, 'tank');
});

test('the followed pool gone: the history starts over on the pool that is left', () => {
  const s = poolSample([fast], null, 'truenas:tank', true);
  assert.equal(s?.id, 'truenas:fast');
  assert.equal(s?.restart, true);
});

test('an install from before this kept its history: it adopts the largest pool without starting over', () => {
  assert.equal(poolSample([fast, tank], null, undefined, true)?.restart, false);
});

test('TrueNAS set up but no pool this time: nothing recorded, and /pool does not take over', () => {
  assert.equal(poolSample(undefined, mount, 'truenas:tank', true), null);
  assert.equal(poolSample([], mount, 'truenas:tank', true), null);
});

test('without TrueNAS, the /pool mount; moving to TrueNAS later starts over', () => {
  assert.deepEqual(poolSample(undefined, mount, undefined, false), { id: 'path:/pool', used: 5 * TB, size: 10 * TB, restart: false });
  assert.equal(poolSample([tank], mount, 'path:/pool', true)?.restart, true);
  assert.equal(poolSample(undefined, null, undefined, false), null);
});
