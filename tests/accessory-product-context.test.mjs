import test from'node:test';
import assert from'node:assert/strict';
import {openStore,now}from'../server/store.mjs';
import {makePreview}from'../server/assistant.mjs';
import {createBuyerInput}from'../server/buyer-input.mjs';
import {formatOfficialProductEvidence}from'../server/wechat/product-evidence.mjs';
import {isProductAccessoryQuestion,isProductQuestion,productClarification,conversationHints}from'../server/conversation-routing.mjs';
import {immediateHandoffCategory,requiredHandoffCategory}from'../shared/reception-policy.mjs';

const reported='您好:请问衣服发货时直接带围巾不',pid='10001797963132',aid='accessory-shop';
const buyer=(id,body)=>({id,role:'buyer',body,meta:'{}'});
const nativeCard=(id='card-message',productId=pid)=>({id,role:'buyer',body:'[商品卡片] '+productId,meta:JSON.stringify({remote:true,msgType:'product_share',productCard:{id:productId}})});

test('product contents and accessories stay product questions even with shipping words and colloquial endings',()=>{
  for(const question of [reported,'请问衣服发货时直接带围巾不','发货包不包括腰带','这款附送帽子吗','这套有胸针不','这件有内搭一起发吗','围巾需要另外买吗','这款带备用纽扣吗','包装清单里包含哪些东西','这款套装包括几件','图里的配饰是一起发的吗','Does this coat come with a scarf?','這件隨衣附送圍巾嗎']){
    assert.equal(isProductAccessoryQuestion(question),true,question);
    assert.equal(isProductQuestion(question),true,question);
    const hints=conversationHints(question);assert.equal(hints.needsProduct,true,question);assert.equal(hints.canHandleOffTopic,false,question);
    const result=productClarification({question});assert.equal(result.action,'clarify',question);assert.equal(result.clarification.question,question);
    assert.match(result.reply,/哪一款|哪款|Which item/);assert.doesNotMatch(result.reply,/人工|稍等|都有|赠送|带围巾/);
  }
});

test('ordinary shipping, store-wide promotions and actual missing-item complaints are not product-inclusion questions',()=>{
  for(const question of ['衣服什么时候发货','快递到哪里了','衣服每单都送围巾吗','满200送围巾吗','我收到的衣服没有围巾','围巾没收到','腰带漏发了给我补寄','配件坏了我要退货','这款是纯棉吗','我想买条腰带','这条腰带发货几天'])assert.equal(isProductAccessoryQuestion(question),false,question);
  // Prospective dispatch now needs the exact product for current stock and
  // fulfilment settings, while remaining distinct from an inclusion question.
  assert.equal(productClarification({question:'衣服什么时候发货'}).clarification.kind,'product');
  assert.equal(productClarification({question:'衣服每单都送围巾吗'}),null);
  assert.equal(requiredHandoffCategory('腰带漏发了给我补寄'),'after-sales');
  assert.equal(immediateHandoffCategory('这款带围巾吗，帮我开发票'),'invoice');
  assert.equal(immediateHandoffCategory('这款带围巾吗，转人工'),'manual');
});

function fixture(t){
  const db=openStore(':memory:',false),stamp=now();t.after(()=>db.close());
  db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(aid,'wechat','配件上下文隔离店','','',stamp,stamp);
  const state={accountId:aid,contents:'衣服一件，围巾一条。'},messages=new Map(),reads=[];
  const fresh=()=>{
    const fetchedAt=now(),product={product_id:pid,status:5,title:'合成短款夹棉外套',spu_code:'SCARF-TEST',attrs:[{attr_key:'包装清单',attr_value:state.contents}],size_chart:{enable:false},skus:[],desc_info:{desc:'包装清单：'+state.contents}};
    return {type:'product',id:pid,accountId:state.accountId,title:product.title,sku:product.spu_code,status:5,
      officialProduct:{accountId:state.accountId,nativeProductId:pid,status:5,dataType:1,fetchedAt},
      officialProductEvidence:formatOfficialProductEvidence({accountId:state.accountId,verifiedAccountId:state.accountId,nativeProductId:pid,product,fetchedAt})};
  };
  const input=createBuyerInput({db,vision:{describe:()=>assert.fail('Accessory context must not invent or read a buyer image')},readCard:async(cid,mid)=>{reads.push({cid,mid});const message=messages.get(mid);assert.equal(JSON.parse(message.meta).productCard.id,pid);return fresh();}});
  const prepare=options=>{for(const row of [...(options.history||[]),...(options.currentMessages||[])])messages.set(row.id,row);return input.prepare({conversationId:'accessory-conversation',accountId:aid,...options});};
  return {db,state,reads,prepare};
}

test('the reported question asks which product before any model call',async t=>{
  const f=fixture(t),result=await makePreview({db:f.db,question:reported,apiKey:'synthetic',fetchImpl:()=>assert.fail('Unknown product contents must be clarified before a model call')});
  assert.equal(result.action,'clarify');assert.equal(result.clarification.kind,'product');assert.equal(result.clarification.question,reported);
  assert.match(result.reply,/商品卡片|链接|款号/);assert.doesNotMatch(result.reply,/人工|稍等/);
});

test('clarification then a native card resumes the original inclusion question and reads current official facts',async t=>{
  const f=fixture(t),clarify=await makePreview({db:f.db,question:reported,apiKey:'synthetic',fetchImpl:()=>assert.fail('No model without product')});
  const card=nativeCard(),understood=await f.prepare({question:card.body,history:[buyer('question',reported),{id:'clarification',role:'assistant',body:clarify.reply,meta:JSON.stringify(clarify)}],currentMessages:[card]});
  assert.equal(understood.question,reported);assert.equal(understood.officialProduct.nativeProductId,pid);assert.equal(f.reads.length,1);
  assert.match(understood.officialProductEvidence[0].body,/衣服一件，围巾一条/);
  const result=await makePreview({db:f.db,accountId:aid,question:understood.question,productMatch:understood.productMatch,buyerLinkEvidence:understood.buyerLinkEvidence,officialProduct:understood.officialProduct,officialProductEvidence:understood.officialProductEvidence,apiKey:'synthetic',fetchImpl:async(_url,options)=>{
    const context=JSON.parse(JSON.parse(options.body).messages[1].content),source=context.knowledge.find(row=>row.source==='wechat-official-online-product');
    assert.equal(context.question,reported);assert.equal(source.nativeProductId,pid);assert.match(source.body,/围巾一条/);
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({action:'answer',answerScope:'knowledge',conversationIntent:'shopping',knowledgeCoverage:'complete',handoffCategory:null,fixedReplyId:null,actionSourceId:null,sourceIds:[source.id],reply:'商品说明标注包含围巾。'})}}]});
  }});
  assert.equal(result.action,'answer');assert.match(result.reply,/围巾/);assert.doesNotMatch(result.reply,/哪一款|人工/);
});

test('legacy which-product prompts recover a colloquial accessory question without a question mark',async t=>{
  const f=fixture(t),card=nativeCard();
  const result=await f.prepare({question:card.body,history:[buyer('original',reported),{id:'legacy',role:'assistant',body:'请发一下商品链接，您问的是哪款呢？',meta:JSON.stringify({action:'clarify'})}],currentMessages:[card]});
  assert.equal(result.question,reported);assert.equal(result.officialProduct.nativeProductId,pid);
});

test('an existing native product is read again for a new accessory question rather than using its old facts',async t=>{
  const f=fixture(t),card=nativeCard('old-card');
  f.state.contents='仅外套一件，不含围巾。';
  const result=await f.prepare({question:'发货时直接带围巾不',history:[card,{id:'old-answer',role:'assistant',body:'先前的商品介绍',meta:JSON.stringify({action:'answer'})}],currentMessages:[buyer('follow-up','发货时直接带围巾不')]});
  assert.equal(result.question,'发货时直接带围巾不');assert.equal(result.officialProduct.nativeProductId,pid);assert.equal(f.reads.length,1);
  assert.match(result.officialProductEvidence[0].body,/不含围巾/);
});

test('human and mandatory handoff boundaries still block historical product inheritance',async t=>{
  const f=fixture(t),card=nativeCard('old-card');
  for(const boundary of [{role:'human',body:'人工正在核实',meta:'{}'},{role:'system',body:'已交回 AI；从下一条买家消息开始自动接待。',meta:'{}'},{role:'assistant',body:'请人工处理',meta:JSON.stringify({action:'handoff',handoffCategory:'invoice',handoffBlocking:true})}]){
    const result=await f.prepare({question:'这款带围巾吗',history:[card,{id:'boundary',...boundary}],currentMessages:[buyer('new-question','这款带围巾吗')]});
    assert.equal(result.officialProduct,null);assert.deepEqual(result.officialProductEvidence,[]);
  }
  assert.equal(f.reads.length,0);
});

test('a foreign-shop card cannot supply an inclusion answer',async t=>{
  const f=fixture(t);f.state.accountId='other-shop';const card=nativeCard();
  await assert.rejects(f.prepare({question:card.body,history:[],currentMessages:[card]}),error=>error.status===409);
});
