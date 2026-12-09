import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../server/store.mjs';
import { makePreview } from '../server/assistant.mjs';

const stamp = '2026-11-27T07:00:00.000Z', pid = '10001827551469';
const stylingQuestion = '这件搭配什么好看，有推荐吗？';
const unavailableReply = '亲这款目前还没有上的呢,或者这边给您推荐其他款式搭配看看哈也是不错的呢~';
const availability = overrides => ({ accountId: 'shop', nativeProductId: pid, status: 5, onSale: true, verified: true, ...overrides });
const response = value => Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(value) } }], usage: { prompt_tokens: 20, completion_tokens: 10 } });
const answer = (reply, sourceIds = ['style']) => ({ action: 'answer', answerScope: 'knowledge', knowledgeCoverage: 'complete', fixedReplyId: null, actionSourceId: null, reply, sourceIds });
const selectedFixed = id => ({ ...answer('', []), fixedReplyId: id });
const contextOf = init => {
  const request = JSON.parse(init.body);
  return JSON.parse(request.messages.find(message => message.role === 'user').content);
};

function fixture(t) {
  const db = openStore(':memory:', false); t.after(() => db.close());
  db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run('shop', 'wechat', '本店', '', '', stamp, stamp);
  db.prepare('INSERT INTO products(id,title,sku,created_at,updated_at) VALUES (?,?,?,?,?)').run('coat', '藏青色休闲外套', '49980', stamp, stamp);
  db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run('style', 'coat', '本款基本属性', '本款为藏青色、宽松版型、休闲风外套。此资料不描述其他搭配商品的销售状态。', '常见问答', 'approved', stamp, stamp);
  const state = availability();
  const options = {
    db, question: stylingQuestion, productId: 'coat', accountId: 'shop', apiKey: 'synthetic-model-key',
    productMatch: { status: 'matched', productId: 'coat', nativeProductId: pid, availability: state },
    officialProduct: { accountId: 'shop', nativeProductId: pid, title: '藏青色休闲外套', status: 5 },
    buyerLinkEvidence: [{ source: 'official-product-card', platform: 'wechat', productId: pid, title: '藏青色休闲外套', availability: state }],
  };
  const fixed = (id = 'video-pants', keywords = ['买家问AI视频上的裤子/搭配'], reply = unavailableReply) => {
    db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run(id, JSON.stringify(keywords), reply, 'exact', 1, stamp, stamp);
    return id;
  };
  return { db, options, fixed, preview: overrides => makePreview({ ...options, ...overrides }) };
}

function noSaleConflict(result, blockedId) {
  assert.notEqual(result.action, 'handoff');
  assert.doesNotMatch(result.reply, /还没有上|未上架|没上架|没有上架|不是在售|不在售|下架|暂时无货|暂时没有货|转人工|人工接管/);
  assert.notEqual(result.fixedReplyId, blockedId);
  assert.equal(result.actionSourceId == null, true);
  assert.deepEqual(result.attachments ?? [], []);
  assert.deepEqual(result.images ?? [], []);
  assert.equal(result.productCard == null, true);
  assert.equal(result.sources?.some(source => source.id === blockedId) ?? false, false);
}

test('fresh scoped official product evidence also supplies state when a legacy match lacks availability',async t=>{
  const f=fixture(t),blockedId=f.fixed('plain-unlisted',['当前商品销售情况']),fetchedAt=new Date().toISOString();
  let calls=0;
  const result=await f.preview({productMatch:{status:'matched',productId:'coat',nativeProductId:pid},buyerLinkEvidence:[],officialProduct:{accountId:'shop',nativeProductId:pid,status:5,dataType:1,fetchedAt},officialProductEvidence:[{id:'official',source:'wechat-official-online-product',accountId:'shop',nativeProductId:pid,status:5,dataType:1,fetchedAt,title:'当前商品',body:'本款为藏青色休闲外套。'}],fetchImpl:async(_url,init)=>{
    calls++;const input=contextOf(init);assert.equal(input.productAvailability.onSale,true);assert.equal(input.fixedReplies.some(rule=>rule.id===blockedId),false);
    return response({action:'clarify',answerScope:'general',knowledgeCoverage:'needs-buyer-info',fixedReplyId:null,reply:'您更喜欢休闲还是通勤风？',sourceIds:[]});
  }});
  assert.equal(calls,1);assert.equal(result.action,'clarify');noSaleConflict(result,blockedId);
});

test('an unresolved video-trouser question keeps its conditions through a clarification',async t=>{
  const f=fixture(t),id=f.fixed();
  const history=[{role:'buyer',body:'视频里搭配的另一条裤子有上架吗？',meta:'{}'},{role:'assistant',body:'您是问视频里那条裤子吗？',meta:JSON.stringify({action:'clarify'})}];
  const result=await f.preview({question:'这条呢？',history,fetchImpl:async(_url,init)=>{assert.ok(contextOf(init).fixedReplies.some(rule=>rule.id===id));return response(selectedFixed(id));}});
  assert.equal(result.mode,'fixed-ai');assert.equal(result.reply,unavailableReply);
});

test('native buyer reference context can identify video trousers while unverified metadata cannot',async t=>{
  for(const remote of [true,false])await t.test(String(remote),async child=>{
    const f=fixture(child),id=f.fixed(),question='这条呢？';
    const history=[{role:'buyer',body:question,meta:JSON.stringify({remote,msgType:'reference',reference:{id:'quoted-video-question',text:'视频里搭配的另一条裤子有上架吗？'}})}];
    const safeReply='这款外套的资料标注为休闲风。';
    const result=await f.preview({question,history,fetchImpl:async(_url,init)=>{assert.equal(contextOf(init).fixedReplies.some(rule=>rule.id===id),remote);return response(remote?selectedFixed(id):answer(safeReply));}});
    assert.equal(result.reply,remote?unavailableReply:safeReply);
  });
});

test('an in-sale native card excludes the unrelated unavailable AI-video rule from styling candidates', async t => {
  const f = fixture(t), blockedId = f.fixed(); let calls = 0;
  const reply = '这件藏青色休闲外套，可以试试浅色直筒裤。您更喜欢休闲还是利落一些的搭配？';
  const result = await f.preview({ fetchImpl: async (_url, init) => {
    calls++;
    const input = contextOf(init);
    assert.equal(input.productAvailability.onSale, true);
    assert.equal(input.fixedReplies.some(rule => rule.id === blockedId), false);
    return response(answer(reply));
  } });
  assert.equal(calls, 1);
  assert.equal(result.action, 'answer');
  assert.equal(result.reply, reply);
  noSaleConflict(result, blockedId);
});

test('selecting a blocked unavailable fixed ID twice stops within two calls and asks styling preferences without actions', async t => {
  const f = fixture(t), blockedId = f.fixed(); let calls = 0;
  const result = await f.preview({ fetchImpl: async (_url, init) => {
    calls++;
    assert.ok(calls <= 2, 'contradiction recovery must have a finite two-call budget');
    assert.equal(contextOf(init).fixedReplies.some(rule => rule.id === blockedId), false);
    return response(selectedFixed(blockedId));
  } });
  assert.ok(calls >= 1 && calls <= 2);
  assert.equal(result.action, 'clarify');
  assert.match(result.reply, /喜欢|偏好|偏爱|风格|休闲|通勤|颜色/);
  assert.doesNotMatch(result.reply, /发一下.*(?:商品|链接)|哪一款/);
  noSaleConflict(result, blockedId);
});

test('plain model unlisted claims receive the same bounded recovery as contradictory fixed selections', async t => {
  const f = fixture(t); let calls = 0;
  const result = await f.preview({ fetchImpl: async () => {
    calls++;
    assert.ok(calls <= 2);
    return response(answer('这款目前还没有上的呢，先看看别的款式搭配吧。'));
  } });
  assert.ok(calls >= 1 && calls <= 2);
  assert.equal(result.action, 'clarify');
  assert.match(result.reply, /喜欢|偏好|偏爱|风格|休闲|通勤|颜色/);
  noSaleConflict(result, 'never-selected');
});

test('one corrected generation can replace a contradictory free-form reply without a third call', async t => {
  const f = fixture(t); let calls = 0;
  const corrected = '这款是藏青色休闲外套，您喜欢搭配牛仔裤还是直筒裤呢？';
  const result = await f.preview({ fetchImpl: async () => {
    calls++;
    assert.ok(calls <= 2);
    return response(answer(calls === 1 ? '这款暂时还没有上架。' : corrected));
  } });
  assert.ok(calls <= 2);
  noSaleConflict(result, 'never-selected');
  if (calls === 2) { assert.equal(result.reply, corrected); assert.equal(result.action, 'answer'); }
  else assert.equal(result.action, 'clarify');
});

test('an exact unavailable rule cannot bypass the verified in-sale guard through the local fixed fast path', async t => {
  const f = fixture(t), question = '这款现在上架了吗？', blockedId = f.fixed('exact-unlisted', [question]); let calls = 0;
  const result = await f.preview({ question, buyerLinkEvidence: [], fetchImpl: async () => {
    calls++; assert.ok(calls <= 2);
    return response(selectedFixed(blockedId));
  } });
  assert.ok(calls <= 2);
  assert.ok(['answer', 'clarify'].includes(result.action));
  noSaleConflict(result, blockedId);
});

test('the main coat being in sale does not establish that another pair of video pants is listed', async t => {
  const f = fixture(t), id = f.fixed(); let calls = 0;
  const result = await f.preview({ question: '视频里搭配的另一条裤子现在有上架吗？', fetchImpl: async (_url, init) => {
    calls++;
    const input = contextOf(init);
    assert.equal(input.productAvailability.nativeProductId, pid);
    assert.ok(input.fixedReplies.some(rule => rule.id === id), 'a rule about another explicitly referenced item is not contradicted by the coat state');
    return response(selectedFixed(id));
  } });
  assert.equal(calls, 1);
  assert.equal(result.mode, 'fixed-ai');
  assert.equal(result.reply, unavailableReply);
  assert.equal(result.fixedReplyId, id);
  assert.doesNotMatch(result.reply, /这条裤子.*在售|可以直接下单|库存充足/);
});

for (const [name, match, links] of [
  ['cross-shop', { status: 'matched', productId: 'coat', nativeProductId: pid, availability: availability({ accountId: 'other-shop' }) }, [{ source: 'official-product-card', platform: 'wechat', productId: pid, availability: availability({ accountId: 'other-shop' }) }]],
  ['unverified', { status: 'matched', productId: 'coat', nativeProductId: pid, availability: availability({ verified: false }) }, [{ source: 'official-product-card', platform: 'wechat', productId: pid, availability: availability({ verified: false }) }]],
  ['unbound', { status: 'matched', productId: 'coat', availability: availability() }, [{ source: 'official-product-card', platform: 'wechat', productId: '999' }]],
]) test(`${name} sale state cannot remove a fixed candidate or override ordinary model selection`, async t => {
  const f = fixture(t), id = f.fixed('ordinary-unlisted', ['当前款是否上架']); let calls = 0;
  const result = await f.preview({ productMatch: match, officialProduct: null, officialProductEvidence: [], buyerLinkEvidence: links, fetchImpl: async (_url, init) => {
    calls++;
    const input = contextOf(init);
    assert.equal(input.productAvailability, null);
    assert.ok(input.fixedReplies.some(rule => rule.id === id));
    return response(selectedFixed(id));
  } });
  assert.equal(calls, 1);
  assert.equal(result.mode, 'fixed-ai');
  assert.equal(result.reply, unavailableReply);
  assert.equal(result.fixedReplyId, id);
});

test('an answered video topic does not unlock its conditional rule for a new generic styling question', async t => {
  const f = fixture(t), blockedId = f.fixed(); let calls = 0;
  const history = [
    { role: 'buyer', body: 'AI视频里搭配的裤子现在上架了吗？' },
    { role: 'assistant', body: unavailableReply, meta: { action: 'answer', fixedReplyId: blockedId } },
  ];
  const result = await f.preview({ history, productMatch: { status: 'matched', productId: 'coat' }, officialProduct: null, buyerLinkEvidence: [], fetchImpl: async (_url, init) => {
    calls++;
    const input = contextOf(init);
    assert.equal(input.productAvailability, null, 'this case isolates the video-topic precondition from the sale-state guard');
    assert.equal(input.fixedReplies.some(rule => rule.id === blockedId), false);
    return response(answer('您想搭配裤装还是裙装，平时喜欢休闲还是通勤风格呢？'));
  } });
  assert.equal(calls, 1);
  noSaleConflict(result, blockedId);
});
