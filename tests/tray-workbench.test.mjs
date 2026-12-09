import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate, setTimeout } from 'node:timers/promises';
import { startTrayWorkspaceWake, trayWorkbenchRequested, trayWorkbenchTitle } from '../src/tray-workbench.mjs';

const firstRevision = `12345678-abcd-4321-9876-123456789abc.${'a'.repeat(64)}`;
const laterRevision = `12345678-abcd-4321-9876-123456789abc.${'b'.repeat(64)}`;
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

test('only the single explicit tray flag enables the dedicated workbench behavior', () => {
  assert.equal(trayWorkbenchRequested('?tray-reminder=1'), true);
  assert.equal(trayWorkbenchRequested('?other=1&tray-reminder=1'), true);
  for (const search of ['', '?tray-reminder', '?tray-reminder=0', '?TRAY-REMINDER=1',
    '?tray-reminder=01', '?tray-reminder=1&tray-reminder=1', '?tray-reminder=1&tray-reminder=0']) {
    assert.equal(trayWorkbenchRequested(search), false, search);
  }
});

test('tray title exposes only the current count and a fresh healthy check timestamp', () => {
  const sync = { ok: true, at: new Date(1_796_657_200_000).toISOString() };
  assert.equal(trayWorkbenchTitle({ count: 3, paused: false, sync }), '【3 条待人工】AI客服 · 托盘 1796657200');
  for (const count of [0, -1, 1.5, '3', NaN]) {
    assert.equal(trayWorkbenchTitle({ count, paused: false, sync }), 'AI客服 · 托盘 1796657200');
  }
  assert.equal(trayWorkbenchTitle({ count: 3, paused: true, sync }), 'AI客服 · 托盘 1796657200');
  for (const unavailable of [undefined, { ...sync, ok: false }, { ok: true, at: 'not a date' }]) {
    assert.equal(trayWorkbenchTitle({ count: 3, paused: false, sync: unavailable }), 'AI客服 · 托盘未连接');
  }
});

test('wake requests use the previous verified revision, wait for refresh, and ignore results after cleanup', async t => {
  const first = deferred(), second = deferred(), refreshed = deferred();
  const calls = [], errors = [];
  let wakes = 0;
  const stop = startTrayWorkspaceWake({
    api(path, method) {
      calls.push([path, method]);
      return calls.length === 1 ? first.promise : second.promise;
    },
    onWake() { wakes++; return refreshed.promise; },
    onError(error) { errors.push(error); },
  });
  t.after(stop);

  await setImmediate();
  assert.deepEqual(calls, [['/tray-workspace-wake', 'GET']]);
  first.resolve({ revision: firstRevision });
  await setImmediate();
  assert.equal(wakes, 1);
  assert.equal(calls.length, 1, 'next wait must not overlap the current refresh');

  refreshed.resolve();
  await setImmediate();
  assert.deepEqual(calls[1], [`/tray-workspace-wake?after=${firstRevision}`, 'GET']);

  stop();
  second.resolve({ revision: laterRevision });
  await setImmediate();
  assert.equal(wakes, 1);
  assert.equal(calls.length, 2);
  assert.deepEqual(errors, []);
});

test('an invalid revision is never used as a cursor and is retried', { timeout: 2_000 }, async t => {
  const retried = deferred();
  const calls = [], errors = [];
  let wakes = 0;
  const stop = startTrayWorkspaceWake({
    api(path, method) {
      calls.push([path, method]);
      if (calls.length === 1) return Promise.resolve({ revision: 'invalid' });
      retried.resolve();
      return new Promise(() => {});
    },
    onWake() { wakes++; },
    onError(error) { errors.push(error); },
    retryDelay: 0,
  });
  t.after(stop);

  await retried.promise;
  assert.deepEqual(calls, [['/tray-workspace-wake', 'GET'], ['/tray-workspace-wake', 'GET']]);
  assert.equal(wakes, 0);
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /无效/);
});

test('cleanup cancels a queued retry after a failed wake request', async t => {
  let calls = 0, wakes = 0, errors = 0;
  const stop = startTrayWorkspaceWake({
    api() { calls++; return Promise.reject(new Error('synthetic connection failure')); },
    onWake() { wakes++; },
    onError() { errors++; },
    retryDelay: 20,
  });
  t.after(stop);

  await setImmediate();
  assert.equal(errors, 1);
  stop();
  await setTimeout(30);
  assert.equal(calls, 1);
  assert.equal(wakes, 0);
});
