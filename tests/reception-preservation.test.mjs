import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {openStore,readSettings} from '../server/store.mjs';
import {makePreview} from '../server/assistant.mjs';
import {createApp} from '../server/app.mjs';
import {approvedTrainingRules} from '../server/training-runtime.mjs';
import {applicableKnowledge} from '../server/knowledge-scope.mjs';
import {approvedDispatchPolicy,verifiedPurchasedDispatchEstimate} from '../server/product-dispatch-policy.mjs';
import {merchantAccessoryPolicyReply} from '../server/merchant-accessory-policy.mjs';
import {merchantFitPolicyReply,MERCHANT_FIT_KNOWLEDGE_TITLE,MERCHANT_FIT_KNOWLEDGE_BODY} from '../server/merchant-fit-policy.mjs';
import {merchantTemperaturePolicyReply,MERCHANT_TEMPERATURE_KNOWLEDGE_TITLE,MERCHANT_TEMPERATURE_KNOWLEDGE_BODY} from '../server/merchant-temperature-policy.mjs';
import {officialProductCompositionReply} from '../server/product-composition.mjs';
import {formatOfficialProductEvidence} from '../server/wechat/product-evidence.mjs';
import {createStockShoppingRecommendations} from '../server/stock-shopping-recommendations.mjs';

// These are synthetic, memory-only preservation contracts. No user database,
// saved connection, remote service or model is read or updated by this suite.
const aid='preservation-shop',otherAid='preservation-other',pid='10004325',sku='820001';
const stamp='2026-12-03T04:00:00.000Z',approvedAt='2026-12-02T04:00:00.000Z',clock=()=>Date.parse(stamp);
const noModel=()=>assert.fail('A preserved deterministic decision must not call a model');
function fixture(t){
  const db=openStore(':memory:',false);t.after(()=>db.close());
  for(const id of [aid,otherAid])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(id,'wechat',id,'','',stamp,stamp);
  db.exec(`CREATE TABLE training_coach_rules(id TEXT PRIMARY KEY,type TEXT,title TEXT,content TEXT,keywords TEXT,question TEXT,answer TEXT,account_id TEXT,product_id TEXT,status TEXT,knowledge_id TEXT,updated_at TEXT)`);
  const knowledge=(id,{title=id,body='已审核的店铺事实。',kind='店铺政策',status='approved',accountId=aid}={})=>{
    db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run(id,null,title,body,kind,status,stamp,stamp);
    if(accountId)db.prepare('INSERT INTO knowledge_accounts VALUES (?,?)').run(id,accountId);
  };
  const fixed=(id,question,reply='店主固定原文。',enabled=1)=>db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run(id,JSON.stringify([question]),reply,'exact',enabled,stamp,stamp);
  const rule=(id,{type='qa',question='这件衣服如何收纳？',answer='平铺折叠后保存在干燥处。',keywords=[],accountId=aid,status='approved',knowledgeId=id+'-knowledge'}={})=>{
    if(type==='qa')knowledge(knowledgeId,{body:answer,accountId});
    db.prepare('INSERT INTO training_coach_rules VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(id,type,id,type==='handoff'?'本类咨询须人工核实。':'',JSON.stringify(keywords),question,answer,accountId,null,status,type==='qa'?knowledgeId:null,stamp);
    return {id,question,answer,knowledgeId};
  };
  const preview=(question,extra={})=>makePreview({db,question,accountId:aid,clock,fetchImpl:noModel,...extra});
  return {db,knowledge,fixed,rule,preview};
}
const storedState=db=>Object.fromEntries(['settings','knowledge','knowledge_accounts','knowledge_platforms','fixed_replies','training_coach_rules','conversations','conversation_accounts','messages'].map(table=>[table,JSON.stringify(db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all())]));
function official({id=pid,title='冬季加厚休闲外套',attrs=[],description='',type=0,days=0,stock=8,merchantSku='STYLE-'+id}={}){
  const product={product_id:id,title,status:5,spu_code:merchantSku,attrs:attrs.map(([attr_key,attr_value])=>({attr_key,attr_value})),desc_info:{desc:description,imgs:[]},spu_deliver_info:{is_spu_range:0},skus:[{sku_id:sku,status:5,out_sku_id:merchantSku,sku_attrs:[{attr_key:'颜色分类',attr_value:'黑色'},{attr_key:'尺码',attr_value:'5XL'}],sku_deliver_info:{stock_type:type,full_payment_presale_delivery_type:0,full_payment_presale_delivery_time:days}}]};
  const source=formatOfficialProductEvidence({accountId:aid,verifiedAccountId:aid,nativeProductId:id,product,fetchedAt:stamp,stockResponse:{errcode:0,data:{spu_stock_list:[{product_id:id,sku_stock:[{sku_id:sku,normal_stock_num:stock}]}]}}});
  return {id,title,sku:merchantSku,accountId:aid,status:5,checkedAt:stamp,officialProduct:{accountId:aid,nativeProductId:id,title,status:5,dataType:1,fetchedAt:stamp},officialProductEvidence:[source]};
}

test('preservation: local decisions leave saved settings, approvals, fixed text and manual conversation states byte-for-byte intact',async t=>{
  const f=fixture(t),settings={...readSettings(f.db),provider:'kimi',model:'kimi-k3',voiceReplies:true,semanticFixedReplies:false,modelProfiles:{'qwen3.7-flash':{enableThinking:false}},merchantDispatchPolicy:approvedDispatchPolicy([aid],approvedAt),connectionPreferences:{accountId:aid,warehouseId:'synthetic-warehouse'},unknownFutureSetting:{enabled:true,values:[1,2,3]}};
  f.db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify(settings));
  f.db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run('human-chat','合成买家',null,'seat-presale','human',7,stamp);
  f.db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run('human-chat',aid);
  f.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run('pending-manual','human-chat','assistant','等候人工处理',JSON.stringify({action:'handoff',handoffCategory:'manual',handoffBlocking:true}),stamp);
  f.knowledge('saved-policy');f.fixed('saved-fixed','这件衣服如何收纳？','  店主原文\n保持换行。  ');f.rule('saved-qa');
  const before=storedState(f.db),result=await f.preview('这件衣服如何收纳？');
  assert.equal(result.mode,'fixed');assert.equal(result.reply,'  店主原文\n保持换行。  ');assert.equal(result.model,null);assert.equal(result.usage,null);
  await f.preview('我要开发票');await f.preview('这件衣服如何收纳？',{requiredCategory:'manual'});
  assert.deepEqual(readSettings(f.db),settings);assert.deepEqual(storedState(f.db),before);
});

test('preservation: pending manual, invoice and actual operations outrank exact fixed and approved QA',async t=>{
  const f=fixture(t);
  for(const [index,question]of ['我要开发票','我要转人工','帮我退款','把M码改成L码'].entries()){
    f.fixed('hard-'+index,question,'不应自动发送。');f.rule('hard-qa-'+index,{question});
    const result=await f.preview(question,{apiKey:'synthetic-unused'});
    assert.equal(result.action,'handoff',question);assert.equal(result.handoffBlocking,true,question);assert.notEqual(result.mode,'fixed');assert.notEqual(result.mode,'training-qa');
  }
  f.fixed('waiting','收纳方法','不应越过等候状态。');
  const result=await f.preview('收纳方法',{requiredCategory:'manual',apiKey:'synthetic-unused'});
  assert.equal(result.action,'handoff');assert.equal(result.handoffCategory,'manual');assert.equal(result.handoffBlocking,true);
});

test('preservation: approved trained handoff precedes fixed, then fixed precedes exact QA without an inference call',async t=>{
  const f=fixture(t),qa=f.rule('priority-qa');f.fixed('priority-fixed',qa.question,'审核固定优先原文。');
  const first=await f.preview(qa.question,{apiKey:'synthetic-unused'});assert.equal(first.mode,'fixed');assert.equal(first.reply,'审核固定优先原文。');
  f.rule('priority-human',{type:'handoff',keywords:['如何收纳']});
  const handoff=await f.preview(qa.question,{apiKey:'synthetic-unused'});assert.equal(handoff.mode,'training-rule');assert.equal(handoff.trainingRuleId,'priority-human');assert.equal(handoff.handoffBlocking,true);
  f.db.prepare("UPDATE training_coach_rules SET status='paused' WHERE id='priority-human'").run();
  f.db.prepare("UPDATE fixed_replies SET enabled=0 WHERE id='priority-fixed'").run();
  const last=await f.preview(qa.question,{apiKey:'synthetic-unused'});assert.equal(last.mode,'training-qa');assert.equal(last.reply,qa.answer);assert.equal(last.model,null);assert.equal(last.usage,null);
});

test('preservation: approved knowledge and linked QA retain scope and pausing semantics',async t=>{
  const f=fixture(t),qa=f.rule('scoped-qa');f.knowledge('draft',{status:'draft'});f.knowledge('foreign',{accountId:otherAid});
  assert.deepEqual(applicableKnowledge(f.db,{accountId:aid}).map(r=>r.id),[qa.knowledgeId]);
  assert.equal(approvedTrainingRules(f.db,{accountId:otherAid}).length,0);
  assert.equal((await f.preview(qa.question)).mode,'training-qa');
  f.db.prepare("UPDATE knowledge SET status='draft' WHERE id=?").run(qa.knowledgeId);
  assert.equal(approvedTrainingRules(f.db,{accountId:aid}).length,0);assert.notEqual((await f.preview(qa.question)).mode,'training-qa');
});

test('preservation: paid exact SKU keeps approved 15/10/7-day estimates even at zero stock',()=>{
  const policy=approvedDispatchPolicy([aid],approvedAt),before=structuredClone(policy);
  for(const [days,expected]of [[15,[10,10]],[10,[5,7]],[7,[3,5]]]){
    const card=official({type:1,days,stock:0}),input={...card,matchingSkuIds:[sku],policy,clock};
    const result=verifiedPurchasedDispatchEstimate(input);assert.equal(result.kind,'presale');assert.equal(result.basis,'payment');assert.deepEqual(result.estimateDays,expected);
    assert.equal(verifiedPurchasedDispatchEstimate({...input,accountId:otherAid}),null);assert.equal(verifiedPurchasedDispatchEstimate({...input,matchingSkuIds:['other-sku']}),null);
    assert.equal(verifiedPurchasedDispatchEstimate({...input,matchingSkuIds:[sku,'other-sku']}),null);
  }
  assert.deepEqual(policy,before);
});

test('preservation: a 48-hour estimate requires current explicit product text and the same positive online and warehouse SKU',()=>{
  const card=official({description:'付款后48小时内发货'}),policy=approvedDispatchPolicy([aid],approvedAt);
  const warehouse={status:'verified',complete:true,accountId:aid,nativeProductId:pid,checkedAt:stamp,items:[{nativeSkuId:sku,availableStock:4}]};
  const input={...card,matchingSkuIds:[sku],policy,warehouse,clock};assert.equal(verifiedPurchasedDispatchEstimate(input).kind,'spot-48-hours');
  for(const change of [{accountId:otherAid},{nativeProductId:'other-product'},{checkedAt:approvedAt},{items:[{nativeSkuId:'other-sku',availableStock:99}]},{items:[{nativeSkuId:sku,availableStock:0}]}])assert.equal(verifiedPurchasedDispatchEstimate({...input,warehouse:{...warehouse,...change}}),null);
  assert.equal(verifiedPurchasedDispatchEstimate({...input,...official({description:''})}),null);
  assert.equal(verifiedPurchasedDispatchEstimate({...input,...official({description:'付款后48小时内发货',stock:0})}),null);
  assert.equal(verifiedPurchasedDispatchEstimate({...input,...official({description:'白色款48小时内发货，黑色款未确认'})}),null);
});

test('preservation: attached accessories are included, separate ones excluded and necklace remains excluded',()=>{
  const card=official(),policy={version:1,enabled:true,approvedBy:'owner',approvedAt,accountIds:[aid],attachedIncluded:true,separateIncluded:false,excludedItems:['项链']};
  const observation=relation=>({id:'approved-relation',source:'official-product-accessory-image',accountId:aid,nativeProductId:pid,status:5,dataType:1,fetchedAt:stamp,observations:[{item:'围巾',relation,imageIndex:1,description:relation==='attached-to-garment'?'围巾固定在衣服领口上。':'围巾单独摆放在衣服旁。',confidence:'high'}],observationPolicy:{version:1,accountId:aid,approvedBy:'owner',approvedAt},scan:{scannedCount:1,total:1,truncated:false}});
  for(const [relation,included]of [['attached-to-garment',true],['separate-from-garment',false]]){
    const result=merchantAccessoryPolicyReply({...card,question:'这款带围巾吗',policy,clock,officialProductEvidence:[...card.officialProductEvidence,observation(relation)]});
    assert.equal(result.action,'answer');assert.equal(result.accessoryPolicy.items[0].included,included);
  }
  const necklace=merchantAccessoryPolicyReply({...card,question:'这款带项链吗',policy,clock});assert.equal(necklace.accessoryPolicy.items[0].included,false);
  const unseen=merchantAccessoryPolicyReply({...card,question:'这款带围巾吗',policy,clock});assert.equal(unseen.action,'clarify');assert.equal(unseen.accessoryPolicy.verified,false);assert.deepEqual(unseen.accessoryPolicy.items,[]);
});

test('preservation: fit, composition and temperature keep distinct factual limits and editable approvals',t=>{
  const f=fixture(t);f.knowledge('fit',{title:MERCHANT_FIT_KNOWLEDGE_TITLE,body:MERCHANT_FIT_KNOWLEDGE_BODY,kind:'尺码版型'});
  f.knowledge('temperature',{title:MERCHANT_TEMPERATURE_KNOWLEDGE_TITLE,body:MERCHANT_TEMPERATURE_KNOWLEDGE_BODY});
  const fit=merchantFitPolicyReply({db:f.db,question:'衣服遮肉吗',accountId:aid,clock});assert.equal(fit.productFit.concealment,true);assert.equal(fit.productFit.visualSlimnessGuaranteed,false);
  const blend=official({title:'标题全棉外套',attrs:[['面料成分','棉40% 聚酯纤维55% 氨纶5%']]});
  const composition=officialProductCompositionReply({...blend,question:'这款是纯棉的吗',clock});assert.equal(composition.productComposition.pureCotton,false);assert.match(composition.reply,/棉40%/);
  for(const [attrs,title,expected]of [[[['品类','棉服'],['填充物','聚酯纤维']],'合成棉服',{min:5,max:10}],[[['品类','羽绒服'],['填充物','90%白鸭绒']],'合成羽绒服',{min:0,max:0}],[[['品类','外套'],['厚薄','常规']],'合成常规外套',{min:15,max:15}]]){
    const result=merchantTemperaturePolicyReply({db:f.db,...official({attrs,title}),question:'这款多少度穿',clock});assert.deepEqual(result.merchantTemperaturePolicy.referenceC,expected);assert.equal(result.merchantTemperaturePolicy.temperatureGuarantee,false);
  }
  assert.equal(merchantTemperaturePolicyReply({db:f.db,...official({title:'标题羽绒服'}),question:'这款多少度穿',clock}),null);
  f.db.prepare("UPDATE knowledge SET status='draft' WHERE id IN ('fit','temperature')").run();
  assert.equal(merchantFitPolicyReply({db:f.db,question:'衣服遮肉吗',accountId:aid,clock}),null);
  assert.equal(merchantTemperaturePolicyReply({db:f.db,...official({attrs:[['品类','棉服'],['填充物','聚酯纤维']]}),question:'这款多少度穿',clock}),null);
});

test('preservation: recommendations honor requested eligible counts without unrelated cards, duplicate native IDs or duplicate merchant styles',async()=>{
  const cards=Array.from({length:6},(_,i)=>official({id:String(20001+i)}));
  cards.push(official({id:'30001',title:'夏季围巾'}),official({id:'30002',stock:0}),official({id:'30003',merchantSku:cards[0].sku}));
  const values=new Map(cards.map(card=>[card.id,card]));
  const service=createStockShoppingRecommendations({clock,random:()=>0.999999,readCatalog:async accountId=>{assert.equal(accountId,aid);return {items:cards.map(({id,title,sku,status,accountId})=>({id,title,sku,status,accountId}))};},readProduct:async(accountId,id,options)=>{assert.equal(accountId,aid);assert.deepEqual(options,{inventory:true});return values.get(id);}});
  for(const count of [1,4,8]){
    const intent={stockShopping:true,inStock:true,key:null,category:null,season:'winter',size:null,dispatch:null,maxResults:count,question:'推荐冬季现货外套'};
    const result=await service.prepare({accountId:aid,intent,question:intent.question,history:[]});
    assert.equal(result.productCards.length,Math.min(count,6));assert.equal(new Set(result.productCards.map(card=>card.id)).size,result.productCards.length);
    assert.equal(new Set(result.productCards.map(card=>values.get(card.id).sku)).size,result.productCards.length);
    assert.ok(result.productCards.every(card=>!['30001','30002'].includes(card.id)));
  }
});

test('preservation: app reception keeps exact fixed and hard handoffs local, and cannot generate while a human owns the chat',async t=>{
  const remote=[];
  const app=createApp({dbPath:':memory:',seed:false,apiKey:'synthetic-preservation-model-key',providerApiKeys:{kimi:'',doubao:''},clock,fetchImpl:async url=>{remote.push(String(url));assert.fail('Preserved app decisions must not make any remote request');}});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const origin='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,body)=>{const response=await fetch(origin+path,{method:'POST',headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},body:JSON.stringify(body)});return {status:response.status,result:await response.json()};};
  app.db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(aid,'wechat',aid,'','',stamp,stamp);
  const text='店主保存的原文\n保留这行。';
  app.db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run('app-fixed',JSON.stringify(['收纳方法','我要开发票','我要人工客服','帮我退款']),text,'exact',1,stamp,stamp);
  app.db.prepare('INSERT INTO conversations (id,buyer,product_id,seat_id,mode,version,created_at) VALUES (?,?,?,?,?,?,?)').run('human-owned-chat','合成买家',null,'seat-presale','human',12,stamp);
  app.db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run('human-owned-chat',aid);
  app.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run('human-owned-question','human-owned-chat','buyer','收纳方法','{}',stamp);
  const before=storedState(app.db),fixed=await request('/api/preview',{question:'收纳方法',accountId:aid});
  assert.equal(fixed.status,200);assert.equal(fixed.result.mode,'fixed');assert.equal(fixed.result.reply,text);assert.equal(fixed.result.usage,null);
  for(const question of ['我要开发票','我要人工客服','帮我退款']){const reply=await request('/api/preview',{question,accountId:aid});assert.equal(reply.status,200);assert.equal(reply.result.action,'handoff');assert.equal(reply.result.handoffBlocking,true);}
  const human=await request('/api/conversations/human-owned-chat/preview',{});assert.equal(human.status,409);
  assert.deepEqual(remote,[]);assert.deepEqual(storedState(app.db),before);
});
