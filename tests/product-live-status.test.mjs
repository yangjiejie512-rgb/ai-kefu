import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../server/app.mjs';
import { now } from '../server/store.mjs';
import { signature } from '../server/wechat/protocol.mjs';
import { encrypt } from './helpers/wechat-fixture.mjs';

const pid = '10001827551469';
const shops = {
  'shop-a': { appId: 'wxaaaaaaaaaaaaaaaa', host: 'relay-a.example.test', token: 'synthetic-product-token-a' },
  'shop-b': { appId: 'wx1234567890abcdef', host: 'relay-b.example.test', token: 'synthetic-product-token-b' },
};
const product = (status = 5, overrides = {}) => ({ product_id: pid, title: '实时状态测试商品', spu_code: '49980', status, head_imgs: [], attrs: [{ attr_key: '版型', attr_value: '宽松' }], ...overrides });
const productResponse = (status, overrides) => Response.json({ errcode: 0, product: product(status, overrides) });
const listing = (status = 11, eventTime = Math.floor(Date.now() / 1000), overrides = {}) => ({
  ToUserName: 'gh_SYNTHETIC_SHOP', FromUserName: 'WECHAT_TEAM_SYNTHETIC', CreateTime: eventTime,
  MsgType: 'event', Event: 'product_spu_listing', ProductSpuListing: { product_id: pid, status, product_type: 1 }, ...overrides,
});

function fixture(t) {
  let secrets = {};
  const plans = new Map(), listings = new Map(), relayItems = new Map(), reads = [], acknowledgements = [];
  const app = createApp({ dbPath: ':memory:', seed: false, apiKey: '', providerApiKeys: { kimi: '', doubao: '' }, wechatDebounceMs: 1_000_000,
    channelSecretStore: { available: true, load: () => secrets, save: value => { secrets = structuredClone(value); } },
    fetchImpl: async (input, init = {}) => {
      const url = new URL(input), body = init.body ? JSON.parse(init.body) : {};
      if (url.pathname === '/cgi-bin/stable_token') {
        const shop = Object.values(shops).find(value => value.appId === body.appid);
        assert.ok(shop, 'token reads must use a synthetic shop');
        return Response.json({ access_token: shop.token, expires_in: 7200 });
      }
      const aid = Object.keys(shops).find(id => shops[id].token === url.searchParams.get('access_token') || shops[id].host === url.hostname);
      assert.ok(aid, 'requests must remain inside synthetic shop endpoints');
      if (url.pathname === '/channels/ec/product/get') {
        assert.equal(body.data_type, 1, 'current product reads must use online data');
        reads.push({ kind: 'product', aid, body });
        const queue = plans.get(aid + ':' + body.product_id);
        return queue?.length ? queue.shift()({ aid, body }) : productResponse(5, { product_id: body.product_id });
      }
      if (url.pathname === '/channels/ec/product/list/get') {
        assert.equal(body.status, 5);
        reads.push({ kind: 'list', aid, body });
        const ids = listings.get(aid) ?? [];
        return Response.json({ errcode: 0, product_ids: ids, total_num: ids.length, next_key: '' });
      }
      if (url.pathname === '/relay/pull') return Response.json({ items: relayItems.get(aid) ?? [], verifiedAt: new Date().toISOString() });
      if (url.pathname === '/relay/ack') {
        acknowledgements.push({ aid, ids: body.ids });
        relayItems.set(aid, (relayItems.get(aid) ?? []).filter(item => !body.ids.includes(item.id)));
        return Response.json({ ok: true });
      }
      assert.fail('Live status tests forbid models, buyer sends and unrelated external calls: ' + url.pathname);
    },
  });
  t.after(() => app.close());
  for (const [aid, shop] of Object.entries(shops)) {
    app.db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(aid, 'wechat', aid, '', '', now(), now());
    app.wechat.setup(aid);
    app.wechat.save(aid, { appId: shop.appId, appSecret: 'syntheticProductSecret2026' + aid.replace('-', ''), relayUrl: 'https://' + shop.host });
  }
  const cache = (aid = 'shop-a', status = 5, id = pid) => app.db.prepare('INSERT OR REPLACE INTO wechat_products VALUES (?,?,?,?,?,?,?)').run(aid, id, '旧缓存商品', '49980', '', status, '2000-01-01T00:00:00.000Z');
  const row = (aid = 'shop-a', id = pid) => app.db.prepare('SELECT * FROM wechat_products WHERE account_id=? AND product_id=?').get(aid, id);
  const queue = (aid, ...responses) => plans.set(aid + ':' + pid, responses.map(value => typeof value === 'function' ? value : () => value));
  const relayEvent = (aid, event, id = 'listing-notification', boundAppId = shops[aid].appId) => {
    const encrypted = encrypt(event, boundAppId, secrets[aid].aesKey), timestamp = String(event.CreateTime), nonce = 'synthetic-listing-nonce';
    relayItems.set(aid, [{ id, envelope: { Encrypt: encrypted }, query: { timestamp, nonce, msg_signature: signature(secrets[aid].callbackToken, timestamp, nonce, encrypted) } }]);
  };
  return { ...app, cache, row, queue, reads, listings, relayEvent, relayItems, acknowledgements };
}

test('fresh off-sale detail removes old sale evidence and a subsequent online read restores the cache', async t => {
  const f = fixture(t); f.cache();
  f.queue('shop-a', productResponse(11));
  await assert.rejects(f.wechat.verifyProduct('shop-a', pid), error => error.productStatus === 11);
  assert.equal(f.row().status, 11);
  assert.equal(f.wechat.catalog.read('shop-a').items.some(item => item.id === pid), false);
  f.queue('shop-a', productResponse(5, { title: '重新上架的商品' }));
  const restored = await f.wechat.verifyProduct('shop-a', pid);
  assert.equal(restored.status, 5);
  assert.ok(Number.isFinite(Date.parse(restored.checkedAt)), 'an API-verified card exposes its check time');
  assert.equal(restored.officialProductEvidence.nativeProductId, pid);
  assert.equal(f.row().status, 5);
  assert.equal(f.row().title, '重新上架的商品');
});

for (const code of [10020052, 10020065]) test(`native product error ${code} invalidates a cached in-sale claim without inventing a delisting reason`, async t => {
  const f = fixture(t); f.cache();
  f.queue('shop-a', Response.json({ errcode: code, errmsg: 'synthetic product unavailable' }));
  await assert.rejects(f.wechat.verifyProduct('shop-a', pid), error => error.wechatCode === code);
  assert.equal(f.row().status, 0);
  assert.equal(f.wechat.catalog.read('shop-a').items.length, 0);
});

for (const failure of ['network', 'http-503', 'expired-token', 'permission-denied']) test(`${failure} cannot turn a failed state check into an asserted delisting`, async t => {
  const f = fixture(t); f.cache();
  const before = { ...f.row() };
  f.queue('shop-a', () => {
    if (failure === 'network') throw new Error('synthetic network failure');
    if (failure === 'http-503') return new Response('{}', { status: 503 });
    return Response.json({ errcode: failure === 'expired-token' ? 40001 : 10020050, errmsg: 'synthetic request denied' });
  });
  await assert.rejects(f.wechat.verifyProduct('shop-a', pid));
  assert.deepEqual({ ...f.row() }, before);
});

test('a slow older online response cannot overwrite a newer interactive off-sale result', async t => {
  const f = fixture(t); f.cache();
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  f.queue('shop-a', async () => { entered.resolve(); await release.promise; return productResponse(5, { title: '过时的在售详情' }); }, productResponse(11));
  const old = f.wechat.verifyProduct('shop-a', pid), discarded = assert.rejects(old, error => error.status === 409);
  await entered.promise;
  try {
    await assert.rejects(f.wechat.verifyProduct('shop-a', pid), error => error.productStatus === 11);
    assert.equal(f.row().status, 11);
  } finally { release.resolve(); }
  await discarded;
  assert.equal(f.row().status, 11);
  assert.notEqual(f.row().title, '过时的在售详情');
});

test('an older unavailable error cannot clear a newer successful in-sale read', async t => {
  const f = fixture(t); f.cache('shop-a', 11);
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  f.queue('shop-a', async () => { entered.resolve(); await release.promise; return Response.json({ errcode: 10020065 }); }, productResponse(5, { title: '最新上架详情' }));
  const old = f.wechat.verifyProduct('shop-a', pid), discarded = assert.rejects(old, error => error.status === 409);
  await entered.promise;
  try { assert.equal((await f.wechat.verifyProduct('shop-a', pid)).status, 5); } finally { release.resolve(); }
  await discarded;
  assert.equal(f.row().status, 5);
  assert.equal(f.row().title, '最新上架详情');
});

test('a newer request still in flight does not invalidate a completed current product read',async t=>{
  const f=fixture(t),entered=Promise.withResolvers(),release=Promise.withResolvers();
  f.queue('shop-a',async()=>{entered.resolve();await release.promise;return productResponse(5,{title:'先完成的有效详情'});});
  const old=f.wechat.verifyProduct('shop-a',pid);await entered.promise;
  const laterEntered=Promise.withResolvers(),laterRelease=Promise.withResolvers();
  f.queue('shop-a',async()=>{laterEntered.resolve();await laterRelease.promise;return productResponse(5,{title:'后完成的有效详情'});});
  const newer=f.wechat.verifyProduct('shop-a',pid);await laterEntered.promise;
  let value;
  try{release.resolve();value=await old;assert.equal(value.isCurrent(),true);assert.equal(f.row().title,'先完成的有效详情');}finally{laterRelease.resolve();}
  await newer;assert.equal(value.isCurrent(),false);assert.equal(f.row().title,'后完成的有效详情');
});

test('a newer network failure supplies no listing observation and cannot discard a valid product response',async t=>{
  const f=fixture(t),entered=Promise.withResolvers(),release=Promise.withResolvers();
  f.queue('shop-a',async()=>{entered.resolve();await release.promise;return productResponse(5,{title:'已核验的有效详情'});});
  const old=f.wechat.verifyProduct('shop-a',pid);await entered.promise;
  f.queue('shop-a',()=>{throw Error('synthetic unreachable endpoint');});
  try{await assert.rejects(f.wechat.verifyProduct('shop-a',pid),/网络请求失败/);}finally{release.resolve();}
  const value=await old;assert.equal(value.isCurrent(),true);assert.equal(f.row().status,5);assert.equal(f.row().title,'已核验的有效详情');
});

test('native listing events update only their shop and older or duplicate events cannot revive an off-sale product', t => {
  const f = fixture(t); f.cache('shop-a'); f.cache('shop-b');
  const eventTime = Math.floor(Date.now() / 1000) - 5;
  f.wechat.ingest('shop-a', listing(11, eventTime));
  assert.equal(f.row('shop-a').status, 11);
  assert.equal(f.row('shop-b').status, 5);
  assert.equal(f.wechat.catalog.read('shop-a').sync.needsRefresh, true);
  const state = f.db.prepare('SELECT scan_id FROM wechat_catalog_state WHERE account_id=?').get('shop-a');
  f.wechat.ingest('shop-a', listing(5, eventTime - 1));
  f.wechat.ingest('shop-a', listing(11, eventTime));
  assert.equal(f.row('shop-a').status, 11);
  assert.equal(f.db.prepare('SELECT scan_id FROM wechat_catalog_state WHERE account_id=?').get('shop-a').scan_id, state.scan_id);
  const accepted = f.db.prepare('SELECT event_time,status FROM wechat_catalog_events WHERE account_id=? AND product_id=?').get('shop-a', pid);
  assert.equal(accepted.event_time, eventTime * 1000);
  assert.equal(accepted.status, 11);
  assert.throws(() => f.wechat.ingest('missing-shop', listing()), /微信小店/);
  assert.equal(f.row('shop-b').status, 5);
  for (const table of ['conversations', 'messages', 'wechat_buyers', 'wechat_outbox']) assert.equal(f.db.prepare('SELECT COUNT(*) n FROM ' + table).get().n, 0, table);
});

test('a non-event message cannot use a listing-shaped body to revive an off-sale product', t => {
  const f = fixture(t); f.cache('shop-a', 11);
  f.wechat.ingest('shop-a', listing(5, Math.floor(Date.now() / 1000), { MsgType: 'text' }));
  assert.equal(f.row().status, 11);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM wechat_catalog_events').get().n, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM conversations').get().n, 0);
});

for (const [name, modify] of [
  ['unknown status', event => { event.ProductSpuListing.status = 3; }],
  ['string status', event => { event.ProductSpuListing.status = '11'; }],
  ['missing timestamp', event => { delete event.CreateTime; }],
  ['future timestamp', event => { event.CreateTime = Math.floor(Date.now() / 1000) + 3600; }],
  ['numeric product identifier', event => { event.ProductSpuListing.product_id = Number(pid); }],
  ['malformed product identifier', event => { event.ProductSpuListing.product_id = '../other-shop'; }],
]) test(`${name} notification requests a fresh scan without inventing an off-sale status`, async t => {
  const f = fixture(t); f.cache(); f.listings.set('shop-a', [pid]);
  f.wechat.catalog.start('shop-a'); await f.wechat.catalog.wait('shop-a');
  assert.equal(f.wechat.catalog.read('shop-a').sync.complete, true);
  const event = listing(); modify(event);
  f.wechat.ingest('shop-a', event);
  assert.equal(f.row().status, 5);
  assert.equal(f.wechat.catalog.read('shop-a').sync.needsRefresh, true);
  const stored = f.db.prepare('SELECT status FROM wechat_catalog_events WHERE account_id=? AND product_id=?').get('shop-a', pid);
  assert.notEqual(stored?.status, 11);
  f.listings.set('shop-a', []);
  f.wechat.catalog.start('shop-a'); await f.wechat.catalog.wait('shop-a');
  assert.equal(f.wechat.catalog.read('shop-a').sync.complete, true);
  assert.equal(f.wechat.catalog.read('shop-a').items.length, 0);
});

test('a down notification fences a slow interactive detail response before it can revive the cached product', async t => {
  const f = fixture(t); f.cache();
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  f.queue('shop-a', async () => { entered.resolve(); await release.promise; return productResponse(5, { title: '事件之前的旧详情' }); });
  const old = f.wechat.verifyProduct('shop-a', pid), discarded = assert.rejects(old, error => error.status === 409);
  await entered.promise;
  try {
    f.wechat.ingest('shop-a', listing(11));
    assert.equal(f.row().status, 11);
  } finally { release.resolve(); }
  await discarded;
  assert.equal(f.row().status, 11);
  assert.notEqual(f.row().title, '事件之前的旧详情');
});

test('an invalidated catalog worker cannot persist its late detail result after a down notification', async t => {
  const f = fixture(t); f.cache(); f.listings.set('shop-a', [pid]);
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  f.queue('shop-a', async () => { entered.resolve(); await release.promise; return productResponse(5, { title: '旧扫描读取的详情' }); });
  f.wechat.catalog.start('shop-a');
  const oldWorker = f.wechat.catalog.wait('shop-a');
  await entered.promise;
  try {
    f.wechat.ingest('shop-a', listing(11));
    assert.equal(f.row().status, 11);
  } finally { release.resolve(); }
  await oldWorker;
  assert.equal(f.row().status, 11);
  assert.notEqual(f.row().title, '旧扫描读取的详情');
  f.listings.set('shop-a', []);
  f.wechat.catalog.start('shop-a'); await f.wechat.catalog.wait('shop-a');
  assert.equal(f.wechat.catalog.read('shop-a').sync.complete, true);
  assert.equal(f.wechat.catalog.read('shop-a').items.length, 0);
});

test('encrypted relay listing notifications are processed and acknowledged without creating buyer conversations or outgoing messages', async t => {
  const f = fixture(t); f.cache('shop-a'); f.cache('shop-b');
  f.relayEvent('shop-a', listing(11), 'encrypted-listing');
  await f.wechat.sync();
  assert.equal(f.row('shop-a').status, 11);
  assert.equal(f.row('shop-b').status, 5);
  const callback = f.db.prepare("SELECT status,payload FROM wechat_callbacks WHERE account_id=?").get('shop-a');
  assert.equal(callback.status, 'processed');
  assert.equal(JSON.parse(callback.payload).Event, 'product_spu_listing');
  assert.deepEqual(f.acknowledgements, [{ aid: 'shop-a', ids: ['encrypted-listing'] }]);
  assert.deepEqual(f.relayItems.get('shop-a'), []);
  for (const table of ['conversations', 'messages', 'wechat_buyers', 'wechat_received', 'wechat_outbox']) assert.equal(f.db.prepare('SELECT COUNT(*) n FROM ' + table).get().n, 0, table);
  f.listings.set('shop-a', []);
  f.wechat.catalog.start('shop-a'); await f.wechat.catalog.wait('shop-a');
  assert.equal(f.wechat.catalog.read('shop-a').sync.complete, true);
  assert.ok(f.reads.some(read => read.kind === 'list' && read.aid === 'shop-a'));
});

test('a validly signed encrypted notification for another AppID cannot update a shop or be acknowledged', async t => {
  const f = fixture(t); f.cache('shop-a'); f.cache('shop-b');
  f.relayEvent('shop-b', listing(11), 'wrong-app-listing', shops['shop-a'].appId);
  await f.wechat.sync();
  assert.equal(f.row('shop-a').status, 5);
  assert.equal(f.row('shop-b').status, 5);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM wechat_callbacks').get().n, 0);
  assert.deepEqual(f.acknowledgements, []);
  assert.equal(f.relayItems.get('shop-b').length, 1);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM conversations').get().n, 0);
});

test('the catalog HTTP GET starts a fresh scan after expiry and reuses a newly completed snapshot', async t => {
  const f = fixture(t); f.cache(); f.listings.set('shop-a', [pid]);
  f.wechat.catalog.start('shop-a'); await f.wechat.catalog.wait('shop-a');
  assert.equal(f.wechat.catalog.read('shop-a').items.length, 1);
  f.db.prepare('UPDATE wechat_catalog_state SET completed_at=? WHERE account_id=?').run('2000-01-01T00:00:00.000Z', 'shop-a');
  f.listings.set('shop-a', []);
  const before = f.reads.filter(read => read.kind === 'list').length;
  f.server.listen(0, '127.0.0.1'); await once(f.server, 'listening');
  const endpoint = 'http://127.0.0.1:' + f.server.address().port + '/api/wechat/shop-a/catalog';
  const first = await fetch(endpoint, { headers: { 'X-Local-Token': f.token } });
  assert.equal(first.status, 200); await first.json();
  await f.wechat.catalog.wait('shop-a');
  const refreshed = f.wechat.catalog.read('shop-a');
  assert.equal(refreshed.sync.complete, true);
  assert.deepEqual(refreshed.items, []);
  const scans = f.reads.filter(read => read.kind === 'list').length;
  assert.ok(scans > before);
  const second = await fetch(endpoint, { headers: { 'X-Local-Token': f.token } });
  assert.equal(second.status, 200);
  assert.equal((await second.json()).sync.complete, true);
  assert.equal(f.reads.filter(read => read.kind === 'list').length, scans);
});
