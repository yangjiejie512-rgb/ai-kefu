import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore, now } from '../server/store.mjs';
import { saveKnowledgeScope } from '../server/knowledge-scope.mjs';
import { retrieveApprovedKnowledge as retrieve, KNOWLEDGE_RETRIEVAL_LIMITS } from '../server/knowledge-retrieval.mjs';

function setup(t) {
  const db = openStore(':memory:');
  t.after(() => db.close());
  const add = (id, { title = id, body = '已审核商品信息。', productId = 'sample-cardigan', status = 'approved', scope } = {}) => {
    db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run(id, productId, title, body, '常见问答', status, now(), now());
    if (scope) saveKnowledgeScope(db, id, scope);
  };
  return { db, add };
}

test('all fitting approved product and general entries are available beyond the old top five', t => {
  const { db, add } = setup(t);
  for (let index = 0; index < 14; index++) add(`product-${index}`);
  add('company', { productId: null });
  add('draft', { status: 'draft' });
  add('paused', { status: 'paused' });
  db.prepare('INSERT INTO products(id,title,created_at,updated_at) VALUES (?,?,?,?)').run('other', '另一商品', now(), now());
  add('other', { productId: 'other' });
  const result = retrieve(db, '商品说明', 'sample-cardigan');
  assert.equal(result.length, 15);
  assert.equal(result.coverage.complete, true);
  assert.equal(result.coverage.total, 15);
  assert.equal(result.some(row => ['draft', 'paused', 'other'].includes(row.id)), false);
  assert.ok(result.every(row => Number.isFinite(row.score)));
  assert.equal(JSON.stringify(result).includes('coverage'), false);
  assert.deepEqual(retrieve(db, '商品说明', null).map(row => row.id), ['company']);
  db.prepare("UPDATE products SET status='archived' WHERE id='sample-cardigan'").run();
  assert.deepEqual(retrieve(db, '商品说明', 'sample-cardigan').map(row => row.id), ['company']);
});

test('expanded retrieval keeps company, channel and shop approval boundaries', t => {
  const { db, add } = setup(t);
  for (const [id, platform] of [['wx-a', 'wechat'], ['wx-b', 'wechat'], ['dy-a', 'douyin']]) {
    db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(id, platform, id, '', '', now(), now());
  }
  add('company', { productId: null });
  add('wechat', { scope: { scopeType: 'platform', platformId: 'wechat' } });
  add('douyin', { scope: { scopeType: 'platform', platformId: 'douyin' } });
  add('shop-a', { scope: { scopeType: 'account', accountId: 'wx-a' } });
  add('shop-b', { scope: { scopeType: 'account', accountId: 'wx-b' } });
  add('unreviewed', { status: 'draft', scope: { scopeType: 'account', accountId: 'wx-a' } });
  assert.deepEqual(retrieve(db, '商品', 'sample-cardigan', 'wx-a').map(row => row.id).sort(), ['company', 'shop-a', 'wechat']);
  assert.deepEqual(retrieve(db, '商品', 'sample-cardigan', 'dy-a').map(row => row.id).sort(), ['company', 'douyin']);
  assert.deepEqual(retrieve(db, '商品', 'sample-cardigan').map(row => row.id), ['company']);
});

test('a collar follow-up finds approved OCR sizing text even without exact wording', t => {
  const { db, add } = setup(t);
  for (let index = 0; index < 10; index++) add(`other-info-${index}`, { body: '商品颜色和洗涤说明。' });
  add('chart', { title: '导入资料', body: '[尺码表识别文本]\nM码胸围96，领围38；L码胸围100，领围40。' });
  const result = retrieve(db, '那领子呢', 'sample-cardigan', null, [{ role: 'buyer', body: '这款M码尺寸是多少' }]);
  assert.equal(result[0].id, 'chart');
  assert.match(result[0].body, /领围38/);
  assert.equal(result.length, 11);
});

test('recent buyer context supports omitted subjects while an explicit new topic wins', t => {
  const { db, add } = setup(t);
  add('chart', { body: '[尺码表识别文本]建议体重100到110斤选M码。' });
  add('returns', { body: '退货运费由买家承担。' });
  add('unrelated', { body: '包装采用纸盒。' });
  const history = [
    { role: 'buyer', body: '我想看尺码表，体重105斤' },
    { role: 'assistant', body: '包装采用纸盒。' },
  ];
  assert.equal(retrieve(db, '那我呢', 'sample-cardigan', null, history)[0].id, 'chart');
  const result = retrieve(db, '退货运费谁承担', 'sample-cardigan', null, history);
  assert.equal(result[0].id, 'returns');
  assert.ok(result[0].score > 0);
  assert.equal(result.find(row => row.id === 'unrelated').score, 0);
});

test('a large library ranks a relevant late entry inside the item budget and reports omissions', t => {
  const { db, add } = setup(t);
  for (let index = 0; index < 95; index++) add(`entry-${index}`, { body: '普通包装说明。' });
  add('chart-last', { body: '[尺码表识别文本]体重130斤参考L码。' });
  const result = retrieve(db, '130斤穿什么尺码', 'sample-cardigan');
  assert.equal(result[0].id, 'chart-last');
  assert.equal(result.length, KNOWLEDGE_RETRIEVAL_LIMITS.maxItems);
  assert.equal(result.coverage.total, 96);
  assert.equal(result.coverage.omitted, 16);
  assert.equal(result.coverage.complete, false);
  assert.equal(result.coverage.reason, 'budget');
});

test('character budget preserves a relevant size table at the end of a large import and short entries', t => {
  const { db, add } = setup(t);
  add('long-import', { title: '商品整页资料', body: '商品包装说明。'.repeat(9000) + '\n[尺码表识别文本]\nM码领围38，L码领围40；130斤参考L码。' });
  for (let index = 0; index < 70; index++) add(`short-${index}`, { body: `该款的第${index}条已审核补充资料。` });
  const result = retrieve(db, '那领子呢', 'sample-cardigan', null, [{ role: 'buyer', body: '130斤想看尺码表' }]);
  assert.equal(result.length, 71);
  assert.match(result[0].body, /M码领围38，L码领围40/);
  assert.ok(result.reduce((sum, row) => sum + row.title.length + row.body.length, 0) <= KNOWLEDGE_RETRIEVAL_LIMITS.maxChars);
  assert.ok(result.coverage.includedChars <= KNOWLEDGE_RETRIEVAL_LIMITS.maxChars);
  assert.equal(result.coverage.complete, false);
  assert.equal(result.coverage.omitted, 0);
  assert.deepEqual(result.coverage.excerptedIds, ['long-import']);
  assert.equal(result[0].excerpted, true);
  for (let index = 0; index < 70; index++) assert.equal(result.find(row => row.id === `short-${index}`).body, `该款的第${index}条已审核补充资料。`);
});

test('all omitted relevance is disclosed and quoted buyer references can guide follow-up retrieval', t => {
  const { db, add } = setup(t);
  for (let index = 0; index < 85; index++) add(`entry-${index}`, { body: '洗护说明：建议手洗。' });
  const result = retrieve(db, '这个呢', 'sample-cardigan', null, [{ role: 'buyer', body: '请看引用', meta: JSON.stringify({ reference: { text: '洗护说明可以手洗吗' } }) }]);
  assert.equal(result.coverage.omittedRelevantCount, 5);
  assert.ok(result.every(row => row.score > 0));
});
