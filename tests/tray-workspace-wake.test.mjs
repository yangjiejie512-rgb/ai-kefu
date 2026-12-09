import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import { createApp } from '../server/app.mjs';
import { createTrayWorkspaceWake } from '../server/tray-workspace-wake.mjs';

const scope = '99999999-1234-4321-9999-0123456789ab';
const first = scope + '.' + 'a'.repeat(64);
const second = scope + '.' + 'b'.repeat(64);

test('the first read returns immediately and waiters share one changed revision read', async t => {
  let revision = first;
  let reads = 0;
  const wake = createTrayWorkspaceWake({ readRevision: () => { reads++; return revision; }, pollMs: 5, minMs: 0 });
  t.after(() => wake.close());
  assert.equal(await wake.wait({ actorId: 'staff' }), first);
  const firstWait = wake.wait({ after: first, actorId: 'staff' });
  const secondWait = wake.wait({ after: first, actorId: 'another' });
  revision = second;
  const readsBeforePoll = reads;
  assert.deepEqual(await Promise.all([firstWait, secondWait]), [second, second]);
  assert.equal(reads, readsBeforePoll + 1);
  assert.equal(await wake.wait({ after: first, actorId: 'staff' }), second);
});

test('an idle wake expires with its unchanged revision and rejects malformed markers', async t => {
  const wake = createTrayWorkspaceWake({ readRevision: () => first, waitMs: 22, pollMs: 7 });
  t.after(() => wake.close());
  const since = performance.now();
  assert.equal(await wake.wait({ after: first, actorId: 'staff' }), first);
  assert.ok(performance.now() - since >= 18);
  for (const after of ['', 'token', first + '\n', scope + '.' + 'a'.repeat(100)]) {
    await assert.rejects(wake.wait({ after, actorId: 'staff' }), { status: 400 });
  }
});

test('an already changed release still waits before waking a client with a cursor', async t => {
  const wake = createTrayWorkspaceWake({ readRevision: () => second, waitMs: 45, pollMs: 4, minMs: 22 });
  t.after(() => wake.close());
  const since = performance.now();
  assert.equal(await wake.wait({ after: first, actorId: 'staff' }), second);
  assert.ok(performance.now() - since >= 20);
});

test('caps duplicate and global waits, and releasing a disconnected actor frees its slot', async t => {
  const wake = createTrayWorkspaceWake({ readRevision: () => first, maxPerActor: 1, maxPending: 2 });
  t.after(() => wake.close());
  const controller = new AbortController();
  const waiter = wake.wait({ after: first, actorId: 'staff', signal: controller.signal });
  await assert.rejects(wake.wait({ after: first, actorId: 'staff' }), { status: 429 });
  const other = wake.wait({ after: first, actorId: 'second' });
  await assert.rejects(wake.wait({ after: first, actorId: 'third' }), { status: 429 });
  controller.abort();
  assert.equal(await waiter, null);
  const replacement = wake.wait({ after: first, actorId: 'staff' });
  wake.close();
  assert.deepEqual(await Promise.all([other, replacement]), [null, null]);
});

test('the HTTP wake requires the existing session and membership and rechecks revocation before responding', async t => {
  const app = createApp({ dbPath: ':memory:', apiKey: '', fetchImpl: () => assert.fail('no external calls') });
  t.after(() => app.close());
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const url = `http://127.0.0.1:${app.server.address().port}/api/tray-workspace-wake`;
  const page = { 'X-Local-Token': app.token };
  const response = (headers = page, query = '') => fetch(url + query, { headers });
  assert.equal((await response()).status, 401);
  for (const [id, role, status] of [['owner','owner','active'],['staff','support','active'],['other','support','invited']]) {
    app.db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run(id, id, id, role, 'synthetic-unused-hash', 0, 'test', 'test');
    app.db.prepare('INSERT INTO access_memberships(user_id,status) VALUES (?,?)').run(id, status);
    const session=({owner:'a',staff:'b',other:'c'})[id].repeat(43);
    app.db.prepare('INSERT INTO access_sessions VALUES (?,?,?,?)').run(createHash('sha256').update(session).digest('hex'), id, Date.now(), Date.now()+60_000);
  }
  const staff = { ...page, Cookie: 'zhiyu_session=' + 'b'.repeat(43) };
  assert.equal((await response()).status, 401);
  assert.equal((await response({ ...staff, 'X-Local-Token': '' })).status, 403);
  assert.equal((await response({ ...page, Cookie: 'zhiyu_session=' + 'c'.repeat(43) })).status, 403);
  assert.equal((await response(staff, '?after=invalid')).status, 400);
  assert.equal((await response(staff, '?after=one&after=two')).status, 400);
  assert.equal((await response({ ...staff, Origin: 'https://foreign.example' })).status, 403);

  const before = app.db.prepare('SELECT total_changes() AS changes').get().changes;
  const initial = await response(staff);
  assert.equal(initial.status, 200);
  assert.equal(initial.headers.get('cache-control'), 'no-store');
  const payload = await initial.json();
  assert.deepEqual(Object.keys(payload), ['revision']);
  assert.equal(payload.revision.length, 101);
  assert.equal(app.db.prepare('SELECT total_changes() AS changes').get().changes, before);

  const arrived = once(app.server, 'request');
  const pending = response(staff, '?after=' + payload.revision);
  await arrived;
  await setImmediate();
  app.db.prepare("UPDATE access_memberships SET status='revoked' WHERE user_id='staff'").run();
  const revoked = await pending;
  assert.equal(revoked.status, 403);
  const failure = await revoked.json();
  assert.equal(failure.code, 'STORE_ACCESS_REQUIRED');
  assert.equal('revision' in failure, false);
});
