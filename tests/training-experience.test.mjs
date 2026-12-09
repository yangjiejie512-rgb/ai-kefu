import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../server/store.mjs';
import { createTrainingExperience } from '../server/training-experience.mjs';

const time = '2026-11-27T04:00:00.000Z';
const actor = { id: 'owner' };
function fixture(t, { coach = false } = {}) {
  const db = openStore(':memory:', false); t.after(() => db.close());
  db.exec(`CREATE TABLE access_users(id TEXT PRIMARY KEY,role TEXT,disabled INTEGER,password_hash TEXT);
    INSERT INTO access_users VALUES ('owner','owner',0,'HASH-NEVER-EXPORT'),('support','support',0,'HASH-OTHER'),('disabled','owner',1,'HASH-DISABLED');`);
  for (const [id, platform] of [['shop-a', 'wechat'], ['shop-b', 'wechat'], ['shop-c', 'douyin']]) db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(id, platform, id + '名称', 'PRIVATE-EXTERNAL-ID', 'PRIVATE-ACCOUNT-NOTE', time, time);
  for (const [id, status] of [['product-3844134842031800432', 'active'], ['other-product', 'active'], ['archived-product', 'archived']]) db.prepare('INSERT INTO products(id,title,sku,status,created_at,updated_at) VALUES (?,?,?,?,?,?)').run(id, id + '商品', '49763', status, time, time);
  if (coach) db.exec(`CREATE TABLE training_coach_rules(id TEXT PRIMARY KEY,type TEXT,title TEXT,content TEXT,keywords TEXT,question TEXT,answer TEXT,account_id TEXT,product_id TEXT,status TEXT,version INTEGER,knowledge_id TEXT,created_by TEXT,reviewed_by TEXT);
    CREATE TABLE training_coach_messages(id TEXT,content TEXT);INSERT INTO training_coach_messages VALUES ('private','UNCONFIRMED-DISCUSSION-SECRET');`);
  const service = createTrainingExperience({ db, isMember: id => ['owner', 'support', 'disabled'].includes(id), clock: () => Date.parse(time) });
  const result = input => service.export({ format: 'json', ...input }, actor);
  const data = input => JSON.parse(result(input).content);
  return { db, service, result, data };
}
function knowledge(db, id, { accountId = null, platform = null, productId = null, status = 'approved', body = id + '正文', kind = '商品知识' } = {}) {
  db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run(id, productId, id + '标题', body, kind, status, time, time);
  if (accountId) db.prepare('INSERT INTO knowledge_accounts VALUES (?,?)').run(id, accountId);
  if (platform) db.prepare('INSERT INTO knowledge_platforms VALUES (?,?)').run(id, platform);
}
function sample(db, id, { accountId = null, productId = null, status = 'approved', route = null, knowledgeId = null, question = '怎样保存', answer = '平铺保存', context = 'PRIVATE-BUYER-CONTEXT', actions = [] } = {}) {
  db.prepare('INSERT OR IGNORE INTO training_batches VALUES (?,?,?,?,?,?,?,?,?,?,?)').run('batch', 'PRIVATE-ORIGINAL-FILENAME.json', 'wechat', null, null, 'batch-fingerprint', 1, 1, 0, 0, time);
  db.prepare('INSERT INTO training_samples VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id, 'batch', accountId, productId, question, answer, JSON.stringify([{ role: 'buyer', body: context }]), status, route, 'fp-' + id, knowledgeId, time, time);
  db.prepare('INSERT INTO training_sample_actions VALUES (?,?)').run(id, JSON.stringify(actions));
}
function fixed(db, id, keywords, reply, enabled = 1) { db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run(id, JSON.stringify(keywords), reply, 'exact', enabled, time, time); }

test('experience export preserves account/platform intersection and product boundaries in full and filtered exports', t => {
  const { db, data } = fixture(t);
  knowledge(db, 'global'); knowledge(db, 'wechat-common', { platform: 'wechat' });
  knowledge(db, 'a-private', { accountId: 'shop-a' }); knowledge(db, 'b-private', { accountId: 'shop-b' });
  knowledge(db, 'douyin-common', { platform: 'douyin' }); knowledge(db, 'a-intersection', { accountId: 'shop-a', platform: 'wechat' });
  knowledge(db, 'invalid-intersection', { accountId: 'shop-a', platform: 'douyin' });
  knowledge(db, 'product-only', { productId: 'product-3844134842031800432' });
  knowledge(db, 'other-product-only', { productId: 'other-product' });
  knowledge(db, 'draft', { status: 'draft' }); knowledge(db, 'archived', { productId: 'archived-product' });
  const all = data();
  assert.equal(all.knowledge.length, 8); assert.equal(all.summary.excluded, 2);
  assert.equal(all.knowledge.find(row => row.id === 'a-private').scope.accountId, 'shop-a');
  assert.equal(all.knowledge.find(row => row.id === 'wechat-common').scope.platformId, 'wechat');
  const a = data({ accountId: 'shop-a', productId: 'product-3844134842031800432' });
  assert.deepEqual(a.knowledge.map(row => row.id), ['a-intersection', 'a-private', 'global', 'product-only', 'wechat-common']);
  assert.doesNotMatch(JSON.stringify(a), /b-private|douyin-common|other-product-only/);
  assert.equal(a.knowledge.find(row => row.id === 'product-only').scope.productId, 'product-3844134842031800432');
});

test('experience export requires the stored active owner and active membership, without creating missing coach tables', t => {
  const { db, service, data } = fixture(t);
  assert.equal(data().scopedRules.length, 0);
  assert.equal(db.prepare("SELECT count(*) n FROM sqlite_master WHERE name='training_coach_rules'").get().n, 0);
  for (const invalid of [null, {}, { id: 'missing' }, { id: 'support', role: 'owner' }, { id: 'disabled' }]) assert.throws(() => service.export({}, invalid), error => [401, 403].includes(error.status));
  assert.throws(() => createTrainingExperience({ db, isMember: () => false }).export({}, actor), error => error.status === 403);
  db.prepare("UPDATE access_users SET role='support' WHERE id='owner'").run();
  assert.throws(() => service.export({}, { ...actor, role: 'owner' }), error => error.status === 403);
});

test('approved coach rules migrate with their exact scope and guidance/handoff boundaries; unapproved rules stay out', t => {
  const { db, data, service } = fixture(t, { coach: true });
  knowledge(db, 'qa-approved', { accountId: 'shop-a' }); knowledge(db, 'qa-draft', { status: 'draft' });
  const add = (id, type, status, account = 'shop-a', kid = null) => db.prepare('INSERT INTO training_coach_rules VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id, type, id + '标题', '先回答问题，不能当商品事实', '["人工优先"]', type === 'qa' ? '怎么存放' : '', type === 'qa' ? '平铺存放' : '', account, null, status, 3, kid, 'PRIVATE-CREATOR-ID', 'PRIVATE-REVIEWER-ID');
  add('guidance', 'guidance', 'approved'); add('handoff', 'handoff', 'approved'); add('qa', 'qa', 'approved', 'shop-a', 'qa-approved');
  add('draft-rule', 'guidance', 'draft'); add('paused-rule', 'handoff', 'paused'); add('b-rule', 'guidance', 'approved', 'shop-b'); add('stale-qa', 'qa', 'approved', null, 'qa-draft');
  const result = data({ accountId: 'shop-a' });
  assert.deepEqual(result.scopedRules.map(row => row.id), ['guidance', 'handoff', 'qa']);
  assert.equal(result.summary.rules, 3); assert.equal(result.scopedRules[0].version, 3);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE-CREATOR-ID|PRIVATE-REVIEWER-ID|UNCONFIRMED-DISCUSSION-SECRET/);
  const md = service.export({ accountId: 'shop-a' }, actor).content;
  assert.match(md, /表达\/流程指导，不是商品事实/); assert.match(md, /优先转人工规则/);
  assert.match(md, /23:00至次日08:00/); assert.match(md, /不能声称查过物流/);
});

test('full approved size charts are preserved without truncation in markdown and JSON', t => {
  const { db, data, service } = fixture(t);
  const table = ['尺码\t胸围\t衣长\t建议体重', ...Array.from({ length: 750 }, (_, i) => `尺码${i}\t${100 + i / 10}\t${80 + i / 10}\t90～110斤`), '最后一行：2XL 胸围120 衣长83 建议150～170斤'].join('\n');
  knowledge(db, 'long-chart', { productId: 'product-3844134842031800432', body: table, kind: '尺码表' });
  assert.equal(data().knowledge[0].body, table);
  assert.ok(service.export({}, actor).content.includes(table));
  assert.equal(data().summary.complete, true);
});

test('coach QA links preserve the narrower knowledge scope and flag independently changed mirrors as conflicts', t => {
  const { db, data } = fixture(t, { coach: true });
  const mirror = '买家问题：怎么存放\n店主确认的标准回答：平铺存放\n来源：超级管理员已确认的训练对话。仅在对应店铺和商品范围内使用。';
  knowledge(db, 'private-qa', { accountId: 'shop-a', body: mirror });
  knowledge(db, 'changed-qa', { accountId: 'shop-a', body: '另一位管理员独立改成了不同的回答' });
  for (const [id, kid] of [['same-source', 'private-qa'], ['changed-source', 'changed-qa']]) db.prepare('INSERT INTO training_coach_rules VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id, 'qa', '存放方法', '存放规则', '[]', '怎么存放', '平铺存放', null, null, 'approved', 1, kid, 'owner', 'owner');
  const all = data(), same = all.scopedRules.find(row => row.id === 'same-source'), changed = all.scopedRules.find(row => row.id === 'changed-source');
  assert.equal(same.scope.accountId, 'shop-a'); assert.equal(same.authoritative, true);
  assert.equal(all.knowledge.find(row => row.id === 'private-qa').sourceCoachRuleId, same.id);
  assert.equal(changed.authoritative, false); assert.match(changed.warning, /不同步.*不能作为确定答案/);
  assert.equal(all.knowledge.find(row => row.id === 'changed-qa').authoritative, false);
  assert.equal(all.summary.conflicts, 1);
  assert.equal(data({ accountId: 'shop-b' }).scopedRules.length, 0);
});

test('enabled conflicting fixed replies are explicitly non-authoritative, including connected aliases', t => {
  const { db, data, service } = fixture(t);
  fixed(db, 'safe', ['你好'], '您好'); fixed(db, 'a', ['退货', '怎么退'], '回答甲');
  fixed(db, 'b', ['退货'], '回答乙'); fixed(db, 'bridge', ['怎么退'], '回答甲'); fixed(db, 'disabled', ['你好'], 'DISABLED-ANSWER', 0);
  db.prepare('INSERT INTO fixed_replies_trash VALUES (?,?,?,?,?,?,?,?)').run('deleted', '["你好"]', 'DELETED-ANSWER', 'exact', 1, time, time, time);
  const result = data();
  assert.equal(result.summary.fixedReplies, 4); assert.equal(result.summary.conflicts, 3);
  assert.equal(result.fixedReplies.find(row => row.id === 'safe').authoritative, true);
  assert.ok(result.fixedReplies.filter(row => row.id !== 'safe').every(row => row.authoritative === false && row.warning));
  assert.doesNotMatch(JSON.stringify(result), /DISABLED-ANSWER|DELETED-ANSWER/);
  assert.match(service.export({}, actor).content, /不能作为确定答案/);
});

test('sample questions and answers migrate without buyer context, arbitrary actions, keys or private links', t => {
  const { db, data } = fixture(t);
  db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify({ storeName: '客服测试', brandTone: '自然耐心', shortReplies: true, modelProfiles: { kimi: { apiKey: 'MODEL-PROFILE-SECRET', baseUrl: 'https://private.api/SECRET-ENDPOINT' } }, customEndpoint: 'PRIVATE-ENDPOINT', password: 'SETTING-PASSWORD' }));
  db.exec(`CREATE TABLE model_secret_store(secret TEXT);INSERT INTO model_secret_store VALUES('PRIVATE-KEYSTORE');
    CREATE TABLE access_sessions(secret TEXT);INSERT INTO access_sessions VALUES('PRIVATE-SESSION');
    CREATE TABLE buyer_profiles(name TEXT);INSERT INTO buyer_profiles VALUES('PRIVATE-BUYER-NAME');
    CREATE TABLE chat_images(id TEXT PRIMARY KEY,name TEXT,mime_type TEXT,image BLOB,kind TEXT);
    CREATE TABLE size_chart_images(id TEXT,knowledge_id TEXT,asset_id TEXT,caption TEXT,width INTEGER,height INTEGER);`);
  db.prepare('INSERT INTO chat_images VALUES (?,?,?,?,?)').run('approved-asset', 'C:\\private\\尺寸.png', 'image/png', Buffer.from('BINARY-NEVER-EXPORT'), 'image');
  db.prepare('INSERT INTO chat_images VALUES (?,?,?,?,?)').run('unreferenced-asset', 'PRIVATE-BUYER-UPLOAD.png', 'image/png', Buffer.from('PRIVATE-BUYER-BYTES'), 'image');
  knowledge(db, 'training-knowledge', { accountId: 'shop-a', body: '买家问法：原问题\n店主审核后的标准回答：原回答\n历史样本前文（用于理解问法，身高体重、偏好、订单情况均不属于当前买家）：\nPRIVATE-EMBEDDED-CUSTOMER-HISTORY\n来源：已审核的真实对话学习样本。' });
  knowledge(db, 'chart', { accountId: 'shop-a' });
  db.prepare('INSERT INTO size_chart_images VALUES (?,?,?,?,?,?)').run('chart-reference', 'chart', 'approved-asset', '尺码原图', 100, 200);
  sample(db, 'approved', { accountId: 'shop-a', knowledgeId: 'training-knowledge', question: '电话13812345678 订单1234567890123456', answer: '联系 buyer@example.com\nAppSecret: PRIVATE-APP-SECRET\n密码：PRIVATE-PASSWORD\nC:\\private\\api.key\nhttps://files.example/picture?signature=PRIVATE-SIGNATURE\nopenid: PRIVATE-OPENID', actions: [
    { type: 'asset', id: 'approved-asset', data: 'PRIVATE-ACTION-BLOB', token: 'PRIVATE-ACTION-TOKEN' },
    { type: 'link', url: 'https://example.com/product?id=12', secret: 'PRIVATE-ACTION-SECRET' },
    { type: 'link', url: 'https://example.com/file?token=PRIVATE-SIGNED-URL' },
    { type: 'quote', conversationId: 'PRIVATE-QUOTE-CONVERSATION' }, { type: 'made-up', password: 'PRIVATE-UNKNOWN-ACTION' },
  ] });
  sample(db, 'draft', { status: 'draft', answer: 'PRIVATE-DRAFT-ANSWER' });
  sample(db, 'manual', { accountId: 'shop-a', route: 'invoice', actions: [{ type: 'asset', id: 'unreferenced-asset' }] });
  sample(db, 'other-shop', { accountId: 'shop-b', answer: 'PRIVATE-OTHER-SHOP-ANSWER' });
  const result = data({ accountId: 'shop-a' }), serialized = JSON.stringify(result);
  assert.doesNotMatch(serialized, /PRIVATE-|MODEL-PROFILE-SECRET|SETTING-PASSWORD|BINARY-NEVER-EXPORT|13812345678|1234567890123456|buyer@example.com|HASH-/);
  assert.match(serialized, /\[手机号\]|\[长编号\]|\[邮箱\]/);
  assert.equal(result.trainingSamples.length, 2); assert.equal(result.trainingSamples.find(row => row.id === 'manual').actions.length, 0);
  assert.deepEqual(result.trainingSamples.find(row => row.id === 'approved').actions.map(row => row.type), ['asset', 'link', 'link', 'quote']);
  assert.equal(result.mediaManifest.length, 1); assert.equal(result.mediaManifest[0].name, '尺寸.png');
  assert.equal(result.mediaManifest[0].bytes, Buffer.byteLength('BINARY-NEVER-EXPORT'));
  assert.equal(result.knowledge.find(row => row.id === 'training-knowledge').sourceTrainingSampleId, 'approved');
  assert.equal(result.currentStyle.storeName, '客服测试');
});

test('experience export validates scope and format, and is deterministic with a fixed clock', t => {
  const { service, result } = fixture(t);
  assert.deepEqual(result(), result());
  for (const input of [{ format: 'xml' }, { accountId: ['shop-a'] }, { productId: 1 }, { productId: 'archived-product' }, { accountId: 'missing' }, []]) assert.throws(() => service.export(input, actor));
});

test('oversized exports fail explicitly instead of creating a silently truncated file', t => {
  const { db, service } = fixture(t);
  knowledge(db, 'oversized', { body: '尺码'.repeat(5 * 1024 * 1024) });
  assert.throws(() => service.export({ format: 'json' }, actor), error => error.status === 413 && /未生成截断文件/.test(error.message));
});
