import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {makePreview} from '../server/assistant.mjs';

const stamp='2026-11-27T07:00:00.000Z',pid='10001797963132';
const availability=(extra={})=>({accountId:'shop',nativeProductId:pid,status:11,onSale:false,verified:true,...extra});
const response=(value)=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}],usage:{prompt_tokens:10,completion_tokens:5}});
function fixture(t){
  const db=openStore(':memory:',false);t.after(()=>db.close());
  db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run('shop','wechat','本店','','',stamp,stamp);
  db.prepare('INSERT INTO products(id,title,sku,created_at,updated_at) VALUES (?,?,?,?,?)').run('coat','外套','49763',stamp,stamp);
  db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run('care','coat','已审核历史洗护','请按洗标轻柔手洗。','洗护','approved',stamp,stamp);
  const options={db,question:'这件怎么洗？',accountId:'shop',productId:'coat',productMatch:{status:'matched',productId:'coat',nativeProductId:pid,availability:availability()}};
  const preview=(extra={})=>makePreview({...options,...extra});
  const fixed=(question,reply)=>db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run('saved',JSON.stringify([question]),reply,'exact',1,stamp,stamp);
  return {db,preview,fixed,options};
}
const answer=(reply='请按洗标轻柔手洗。',sourceIds=['care'])=>({action:'answer',answerScope:'knowledge',knowledgeCoverage:'complete',fixedReplyId:null,actionSourceId:null,reply,sourceIds});

test('verified non-sale status answers availability questions without an unnecessary human handoff',async t=>{
  const f=fixture(t),result=await f.preview({question:'这件还有货可以买吗？',fetchImpl:()=>assert.fail('verified state needs no model')});
  assert.equal(result.action,'answer');assert.equal(result.mode,'product-status');assert.match(result.reply,/不是在售/);assert.equal(result.sources[0].source,'wechat-product-status');assert.match(result.sources[0].body,/11/);
});

test('off-sale context retains approved historical facts and excludes an older on-sale snapshot',async t=>{
  const f=fixture(t);let context,instruction;
  const result=await f.preview({apiKey:'synthetic',officialProduct:{accountId:'shop',nativeProductId:pid,status:5},officialProductEvidence:[{id:'old-online',source:'wechat-official-online-product',accountId:'shop',nativeProductId:pid,status:5,dataType:1,fetchedAt:new Date().toISOString(),title:'旧在售资料',body:'旧在售事实'}],fetchImpl:async(_url,options)=>{
    const messages=JSON.parse(options.body).messages;context=JSON.parse(messages[1].content);instruction=messages[0].content;
    return response(answer());
  }});
  assert.equal(result.reply,'请按洗标轻柔手洗。');assert.equal(result.action,'answer');assert.equal(context.productAvailability.onSale,false);
  assert.ok(context.knowledge.some(item=>item.id==='care'));assert.ok(context.knowledge.some(item=>item.source==='wechat-product-status'));assert.equal(context.knowledge.some(item=>item.id==='old-online'),false);
  assert.match(instruction,/下架并不使已审核/);assert.equal(f.db.prepare("SELECT status FROM knowledge WHERE id='care'").get().status,'approved');assert.equal(f.db.prepare("SELECT status FROM products WHERE id='coat'").get().status,'active');
});

test('incidental model claims that an off-sale item is in stock or purchasable are blocked',async t=>{
  const f=fixture(t),result=await f.preview({apiKey:'synthetic',fetchImpl:async()=>response(answer('这款有现货，可以直接下单，洗涤时请轻柔手洗。'))});
  assert.equal(result.mode,'product-status');assert.match(result.reply,/不是在售/);assert.doesNotMatch(result.reply,/有现货|可以直接下单/);assert.equal(result.usage.input,10);
});

test('safe saved historical wording remains exact while conflicting sale wording cannot override current status',async t=>{
  const first=fixture(t);first.fixed('洗护说明','亲，请按原洗涤标签轻柔手洗。');
  const safe=await first.preview({question:'洗护说明',fetchImpl:()=>assert.fail('exact saved match remains local')});assert.equal(safe.mode,'fixed');assert.equal(safe.reply,'亲，请按原洗涤标签轻柔手洗。');
  const second=fixture(t);second.fixed('了解这件','这款目前在售，有现货，可以直接下单。');
  const conflict=await second.preview({question:'了解这件',fetchImpl:()=>assert.fail('exact match does not require a model')});assert.equal(conflict.mode,'product-status');assert.match(conflict.reply,/不是在售/);
});

test('semantic fixed-reply selection preserves safe original text and checks only contradictory sale claims',async t=>{
  for(const reply of ['请按洗标轻柔手洗。','目前有货，可以下单。']){
    const f=fixture(t);f.fixed('洗涤说明',reply);
    const result=await f.preview({apiKey:'synthetic',buyerLinkEvidence:[{source:'official-product-card',platform:'wechat',productId:pid,availability:availability()}],fetchImpl:async(_url,options)=>{
      const input=JSON.parse(JSON.parse(options.body).messages[1].content);assert.equal(input.fixedReplies.some(item=>item.id==='saved'),reply.startsWith('请按'));
      return response({...answer('',[]),fixedReplyId:'saved'});
    }});
    if(reply.startsWith('请按')){assert.equal(result.mode,'fixed-ai');assert.equal(result.reply,reply);assert.equal(result.fixedReplyId,'saved');}
    else{assert.equal(result.mode,'product-status');assert.match(result.reply,/不是在售/);}
  }
});

test('unverified, cross-shop, mismatched or unbound availability never becomes trusted state evidence',async t=>{
  const f=fixture(t);
  const invalid=[
    {...f.options.productMatch,availability:availability({verified:false})},
    {...f.options.productMatch,availability:availability({accountId:'other-shop'})},
    {...f.options.productMatch,nativeProductId:'200',availability:availability()},
    {...f.options.productMatch,availability:availability({status:5,onSale:false})},
    {status:'matched',productId:'coat',availability:availability()},
  ];
  for(const productMatch of invalid){let context;const result=await f.preview({productMatch,apiKey:'synthetic',fetchImpl:async(_url,options)=>{context=JSON.parse(JSON.parse(options.body).messages[1].content);return response(answer());}});assert.equal(result.reply,'请按洗标轻柔手洗。');assert.equal(context.productAvailability,null);assert.equal(context.knowledge.some(item=>item.source==='wechat-product-status'),false);}
});

test('status 5 restores online evidence without claiming that sale status proves SKU stock quantity',async t=>{
  const f=fixture(t);let context,instruction;
  await f.preview({productMatch:{...f.options.productMatch,availability:availability({status:5,onSale:true})},officialProduct:{accountId:'shop',nativeProductId:pid,status:5},officialProductEvidence:[{id:'online',source:'wechat-official-online-product',accountId:'shop',nativeProductId:pid,status:5,dataType:1,fetchedAt:new Date().toISOString(),title:'线上商品',body:'官方洗护建议轻柔手洗。'}],apiKey:'synthetic',fetchImpl:async(_url,options)=>{const messages=JSON.parse(options.body).messages;context=JSON.parse(messages[1].content);instruction=messages[0].content;return response(answer());}});
  assert.equal(context.productAvailability.onSale,true);assert.ok(context.knowledge.some(item=>item.id==='online'));assert.match(instruction,/状态5本身也不证明库存数量/);
});

test('mandatory human categories still take priority over availability and conditional future language stays unchanged',async t=>{
  const f=fixture(t);
  for(const question of ['我要开发票，这件还有货吗','我要人工客服','帮我把订单改成L码']){const result=await f.preview({question,fetchImpl:()=>assert.fail('mandatory request needs no model')});assert.equal(result.action,'handoff');}
  const reply='这款目前不在售，重新上架后可以下单。已购商品请按洗标轻柔手洗。';
  const result=await f.preview({apiKey:'synthetic',fetchImpl:async()=>response(answer(reply))});assert.equal(result.reply,reply);assert.equal(result.mode,'model');
});

test('mentioning that an already purchased item is off sale does not replace its historical washing answer',async t=>{
  const f=fixture(t),reply='已购的这款外套请按洗标轻柔手洗。';let called=false;
  const result=await f.preview({question:'这件已经下架了，之前买的怎么洗？',apiKey:'synthetic',fetchImpl:async()=>{called=true;return response(answer(reply));}});
  assert.equal(called,true);assert.equal(result.action,'answer');assert.equal(result.mode,'model');assert.equal(result.reply,reply);
});
