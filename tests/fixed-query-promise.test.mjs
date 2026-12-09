import test from 'node:test';
import assert from 'node:assert/strict';
import {deferredFixedQueryPromise} from '../shared/fixed-query-promise.mjs';
import {openStore,now} from '../server/store.mjs';
import {fixedCandidates,fixedReply,fixedReplyIntentConflict,hasFixedReplyConflict,matchesFixedReply} from '../server/fixed-replies.mjs';

const reportedReply='亲您稍等这边帮您看看库存有没有现货，有的话您拍下给您第一时间发出！';

test('transitional query promises are not completed stock, logistics or product answers',()=>{
  for(const [reply,kind] of [
    [reportedReply,'stock'],
    ['亲，稍等一下，我帮您查库存。','stock'],
    ['我先核实一下有没有现货，稍后回复您。','stock'],
    ['我先核实库存，有现货的话明天就发出。','stock'],
    ['您好，正在查询库存中，请稍候。','stock'],
    ['您稍等，我帮您查一下物流，查完告诉您。','logistics'],
    ['这边帮您看看订单的发货情况，请稍等。','logistics'],
    ['我来查看一下尺码表，稍后给您回复。','product'],
    ['我帮您核实一下，确认后再答复您。','product'],
    ['亲稍等，客服这边帮您核实库存，核实好给您回复。','stock'],
    ['我是AI客服，这边帮您核实一下面料。','product'],
    ["Let me check the stock for you.",'stock'],
    ["I'll check your tracking. Please wait.",'logistics'],
  ])assert.equal(deferredFixedQueryPromise(reply)?.kind,kind,reply);
});

test('substantive approved policies and concrete results survive a lookup opener',()=>{
  for(const reply of [
    '现货付款后48小时内发货，预售按商品页面标注的时间发货。',
    '我先查一下库存，现货48小时内发货，预售15天内发货。',
    '我帮您看看，预售按商品页面承诺时间发货。',
    '您稍等我查看一下，库存有8件。',
    '我帮您核实一下，这款目前有现货。',
    '我帮您查看一下物流，包裹已揽收，运单号SF123456789。',
    '我帮您看看尺码表，衣长60厘米，胸围105厘米。',
    '我帮您核实一下，面料是95%棉。',
    '我先帮您看看，本店支持七天无理由退货。',
    '商品支持七天无理由退货，不影响二次销售即可。',
    'Let me check. This ships within 48 hours.',
    '已查询到包裹运输中。',
    '我帮您查询到物流显示包裹已签收。',
  ])assert.equal(deferredFixedQueryPromise(reply),null,reply);
});

test('manual after-sales waiting notices and ordinary clarifications remain available',()=>{
  for(const reply of [
    '请您稍等，这个问题需要人工客服进一步核实和处理。',
    '这个问题需要人工客服进一步核实和处理，目前人工客服已经下班，需要等明天早上8点才会回答。',
    '我帮您转人工核实订单，请稍等。',
    '售后专员会进一步核实并处理您的退款，请您耐心等待。',
    '退款申请已提交，请等待平台审核。',
    '您要查哪笔订单呢？请发一下订单卡片。',
    '请发一下订单号，我帮您查询物流。',
    '我帮您查一下，麻烦提供对应的商品卡片。',
    '您是想问哪一款？我先核实一下。',
    '您好，这款是弯刀牛仔裤。您平时穿多大码，或者提供身高和体重，我帮您查看对应规格。',
    '您一般穿什么尺码呢？我再帮您查看对应规格。',
    '您身高体重多少呢？我帮您查看对应规格。',
    '您想看哪一款呢？请发商品卡片，我再按这款的资料帮您看。',
    '暂时无法查询库存，请稍后重试。',
    '您好，请问有什么可以帮您？',
    '亲这款目前还没有上的呢,或者这边给您推荐其他款式搭配看看哈也是不错的呢~',
    '这款目前还没有上的呢，先看看别的款式搭配吧。',
    '这件休闲外套可以配浅色裤子，您看看喜欢吗？',
    '',
  ])assert.equal(deferredFixedQueryPromise(reply),null,reply);
});

test('the reported promise is excluded from exact and semantic selections without altering its preset',t=>{
  const db=openStore(':memory:',false);t.after(()=>db.close());
  const question='我今天下单什么时候发货呢';
  const rule={id:'deferred-stock',keywords:[question],reply:reportedReply,matchMode:'exact'};
  const insert=db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)');
  insert.run(rule.id,JSON.stringify(rule.keywords),rule.reply,rule.matchMode,1,now(),now());
  insert.run('policy',JSON.stringify(['现货发货时间']),'现货付款后48小时内发货。','exact',1,now(),now());
  insert.run('manual',JSON.stringify(['我要退款']),'请稍等，人工客服会核实并处理您的退款。','exact',1,now(),now());
  assert.ok(fixedReplyIntentConflict(question,rule));
  assert.equal(matchesFixedReply(question,rule),false);
  assert.equal(fixedReply(db,question),null);
  assert.equal(hasFixedReplyConflict(db,question),false);
  assert.deepEqual(fixedCandidates(db,question).map(row=>row.id).sort(),['manual','policy']);
  assert.equal(fixedReply(db,'现货发货时间')?.fixedReplyId,'policy');
  assert.equal(fixedReply(db,'我要退款')?.fixedReplyId,'manual');
  assert.deepEqual({...db.prepare('SELECT reply,enabled FROM fixed_replies WHERE id=?').get(rule.id)},{reply:reportedReply,enabled:1});
});

test('buyer instructions and previously verified size charts are not assistant lookup promises',()=>{
  for(const reply of [
    '请先核对包裹面单和商品款号，确认是否与订单一致，再提供对应订单信息。',
    '针织衫可以平铺叠好收纳，避免长时间悬挂拉伸。先确认衣物干燥，存放在干燥通风处，具体护理以洗护标签为准。',
    '您想看哪个码呢？我按这款已经核对的尺码表帮您看。',
    '我按这款已经核对的尺码表帮您看。',
    '先核对第一份已保存的资料。',
    '先核对第二份已保存的资料。',
    '请您先核对订单，核实后再回复对应信息。',
    '您先看看。',
  ])assert.equal(deferredFixedQueryPromise(reply),null,reply);
  for(const reply of [reportedReply,'我先核对一下库存，稍后回复您。','我正在查询库存，请稍等。'])assert.ok(deferredFixedQueryPromise(reply),reply);
});
