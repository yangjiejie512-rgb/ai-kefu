import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {createBuyerInput} from '../server/buyer-input.mjs';
import {sentRecommendationCard} from '../shared/product-recommendation-context.mjs';
import {isStockSpecificationReply} from '../shared/product-stock-context.mjs';

const stamp='2026-11-29T12:00:00.000Z',cottonId='10001797963132',downId='10001797963139';
const buyer=(body,extra={})=>({id:'buyer-'+body,role:'buyer',body,meta:JSON.stringify(extra)});
const cottonCard=()=>buyer('[商品卡片] '+cottonId,{remote:true,msgType:'product_share',productCard:{id:cottonId}});
const recommendation=(extra={},message={})=>({id:'sent-recommendation',role:'assistant',body:'给您看看这款羽绒服。',meta:JSON.stringify({mode:'product-recommendation',action:'answer',officialRecommendation:true,recommendation:{category:'羽绒服'},remote:true,delivery:'sent',sentAt:stamp,productCard:{id:downId,title:'用于发送时的旧标题',accountId:'wx-a',status:5},...extra}),...message});
const evidence=(id,title)=>({id:'wechat-online:wx-a:'+id,source:'wechat-official-online-product',accountId:'wx-a',nativeProductId:id,status:5,dataType:1,fetchedAt:stamp,title,body:'当前平台返回的真实商品信息。'});

function fixture(t,{onRead,withoutReadProduct=false}={}){
  const db=openStore(':memory:',false);t.after(()=>db.close());
  for(const [id,title,sku] of [['cotton','49763 棉服','49763'],['down','04391 羽绒服','04391']])db.prepare('INSERT INTO products(id,title,sku,created_at,updated_at) VALUES (?,?,?,?,?)').run(id,title,sku,stamp,stamp);
  for(const id of ['wx-a','wx-b'])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(id,'wechat',id,'','',stamp,stamp);
  const cards=new Map([[cottonId,{id:cottonId,type:'product',accountId:'wx-a',title:'49763 棉服',sku:'49763',status:5,officialProductEvidence:evidence(cottonId,'49763 棉服')}],[downId,{id:downId,accountId:'wx-a',title:'04391 羽绒服',sku:'04391',status:5,officialProductEvidence:evidence(downId,'04391 羽绒服')}]]);
  const productCalls=[],cardCalls=[],visionCalls=[];
  const service=createBuyerInput({db,vision:{describe:async(cid,mid)=>{visionCalls.push({cid,mid});throw Error('old screenshot must not be read');}},
    readCard:async(cid,mid)=>{cardCalls.push({cid,mid});return cards.get(cottonId);},
    ...(!withoutReadProduct?{readProduct:async(aid,pid)=>{productCalls.push({aid,pid});return onRead?onRead(aid,pid):cards.get(pid);}}:{})});
  const prepare=(question='这件有M吗',history=[cottonCard(),buyer('你有羽绒服吗'),recommendation()],extra={})=>service.prepare({question,history,currentMessages:[buyer(question)],accountId:'wx-a',conversationId:'synthetic-conversation',...extra});
  return {db,cards,productCalls,cardCalls,visionCalls,prepare};
}

test('confirmed AI recommendation is the newest same-shop product for stock and measurement follow-ups',async t=>{
  const f=fixture(t);
  for(const question of ['这件有M吗','有没有L码','衣长多少']){
    const result=await f.prepare(question);
    assert.equal(result.productMatch.productId,'down');assert.equal(result.productMatch.nativeProductId,downId);
    assert.equal(result.officialProduct.nativeProductId,downId);assert.equal(result.officialProduct.title,'04391 羽绒服');
    assert.deepEqual(result.officialProductEvidence,[evidence(downId,'04391 羽绒服')]);
    assert.equal(result.buyerLinkEvidence[0].source,'official-product-recommendation');assert.equal(result.buyerLinkEvidence[0].productId,downId);
    assert.equal(result.question,question);assert.deepEqual(result.buyerMediaEvidence,[]);
  }
  assert.deepEqual(f.productCalls,Array.from({length:3},()=>({aid:'wx-a',pid:downId})));assert.deepEqual(f.cardCalls,[]);
});

test('a delivered same-shop no-more-results text preserves the previous garment for a fresh stock read',async t=>{
  const f=fixture(t),more={id:'more-result',role:'assistant',body:'目前暂时只找到刚才那款符合要求。',meta:JSON.stringify({mode:'product-recommendation',action:'answer',remote:true,delivery:'sent',sentAt:stamp,
    recommendation:{accountId:'wx-a',verified:false,continuation:true},clarification:{kind:'shopping',stage:'more-results'}})};
  const result=await f.prepare('那刚才那款有现货吗',[recommendation(),buyer('就一款吗？还有吗？'),more]);
  assert.equal(result.officialProduct?.nativeProductId,downId);assert.deepEqual(f.productCalls,[{aid:'wx-a',pid:downId}]);
});

test('foreign, incomplete and unsent no-more-results texts never revive the earlier recommendation',async t=>{
  const f=fixture(t);
  for(const override of[{remote:false},{delivery:'queued'},{sentAt:null},{recommendation:{accountId:'wx-b',verified:false,continuation:true}}]){
    const meta={mode:'product-recommendation',action:'answer',remote:true,delivery:'sent',sentAt:stamp,recommendation:{accountId:'wx-a',verified:false,continuation:true},clarification:{kind:'shopping',stage:'more-results'},...override};
    const result=await f.prepare('那刚才那款有现货吗',[recommendation(),{role:'assistant',body:'目前暂时只找到刚才那款。',meta:JSON.stringify(meta)}]);
    assert.equal(result.officialProduct,null);
  }
  assert.deepEqual(f.productCalls,[]);
});

test('ready-stock, pre-sale and product shipping follow-ups freshly query the delivered recommendation',async t=>{
  const f=fixture(t);
  const questions=['是否有现货呢这款','有现货吗','这款是预售还是现货','没有现货要多久补货','这款要多久发货','现在拍这条什么时候能发货','這款有現貨嗎','Is this in stock?','Is it a pre-order?','Is it ready to ship?'];
  const latest=evidence(downId,'04391 羽绒服');latest.body='刚查询的商品资料，按当前平台数据核实库存。';
  f.cards.get(downId).officialProductEvidence=latest;
  for(const question of questions){
    const result=await f.prepare(question);
    assert.equal(result.officialProduct?.nativeProductId,downId,question);
    assert.deepEqual(result.officialProductEvidence,[latest],question);
    assert.equal(result.buyerLinkEvidence[0]?.source,'official-product-recommendation',question);
    assert.equal(result.question,question);
  }
  assert.deepEqual(f.productCalls,questions.map(()=>({aid:'wx-a',pid:downId})));
  assert.deepEqual(f.cardCalls,[]);assert.deepEqual(f.visionCalls,[]);
});

test('availability wording cannot revive unconfirmed cards or cross product and human boundaries',async t=>{
  const f=fixture(t),question='是否有现货呢这款';
  for(const extra of [{delivery:'queued'},{delivery:'failed'},{delivery:'cancelled'},{sentAt:undefined},{productCard:{id:downId,accountId:'wx-b',status:5}}]){
    const result=await f.prepare(question,[cottonCard(),recommendation(extra)]);
    assert.equal(result.productMatch?.status,'unmatched');assert.equal(result.officialProduct,null);
  }
  for(const boundary of [
    {role:'human',body:'人工已接管',meta:'{}'},
    {role:'system',body:'已交回 AI',meta:'{}'},
    {role:'assistant',body:'等待人工处理',meta:JSON.stringify({action:'handoff',handoffCategory:'after-sales',handoffBlocking:true})},
    buyer('这是另外一款'),
    buyer('https://store.weixin.qq.com/shop/a/unknown-new-product'),
  ]){
    const result=await f.prepare(question,[cottonCard(),recommendation(),boundary]);
    assert.equal(result.officialProduct,null,boundary.body);assert.deepEqual(result.officialProductEvidence,[]);
  }
  for(const current of ['另一款有没有现货','这款有没有现货，转人工','这款有没有现货，我要开发票']){
    const result=await f.prepare(current);
    assert.equal(result.officialProduct,null,current);
  }
  assert.deepEqual(f.productCalls,[]);assert.deepEqual(f.cardCalls,[]);
  const changed=await f.prepare(question,[recommendation(),cottonCard()]);
  assert.equal(changed.officialProduct.nativeProductId,cottonId);assert.equal(f.cardCalls.length,1);
});

test('short color and size selections after a stock question query the same delivered product again',async t=>{
  const f=fixture(t);
  for(const action of ['answer','clarify']){
    const pending={id:'stock-'+action,role:'assistant',body:'您想要哪个颜色和尺码？',meta:JSON.stringify({mode:'product-stock',action,clarification:{kind:'product-stock',nativeProductId:downId}})};
    for(const question of ['绿色 M码','M码','L呢？','黑色','我要米白色XL码','2XL']){
      const before=f.productCalls.length,result=await f.prepare(question,[recommendation(),buyer('是否有现货呢这款'),pending]);
      assert.equal(result.officialProduct?.nativeProductId,downId,action+' '+question);
      assert.equal(f.productCalls.length,before+1);assert.equal(result.question,question);
    }
  }
  assert.deepEqual(f.cardCalls,[]);
});

test('a stock selector is a bare color or size response, not an arbitrary short conversation',()=>{
  for(const question of ['绿色M码','M码','我换成L码','杏色','42码','藏青','L呢？','我要米白色XL码','雾霾蓝M'])assert.equal(isStockSpecificationReply(question),true,question);
  for(const question of ['这款版型正吗','绿色好看吗','你好','谢谢','要吃什么','这是什么色','红色衣服多少钱','另一款M码','M码帮我退款','款号49763','https://store.weixin.qq.com/shop/a/new',''])assert.equal(isStockSpecificationReply(question),false,question);
});

test('short stock selectors need an active stock prompt and cannot bridge new topics or human requests',async t=>{
  const f=fixture(t),pending={id:'stock',role:'assistant',body:'您想要哪个颜色和尺码？',meta:JSON.stringify({mode:'product-stock',action:'clarify',clarification:{kind:'product-stock',nativeProductId:downId}})};
  for(const question of ['你好','今天吃什么','谢谢','绿色M码我想退货','我要另一款','https://store.weixin.qq.com/shop/a/new-product']){
    const result=await f.prepare(question,[recommendation(),pending]);
    assert.equal(result.officialProduct,null,question);
  }
  for(const question of ['M码','L呢？','黑色']){
    const withoutPrompt=await f.prepare(question,[recommendation()]);assert.equal(withoutPrompt.officialProduct,null,question);
    for(const boundary of [buyer('换另一款'),buyer('今天吃什么'),{role:'human',body:'人工处理',meta:'{}'},{role:'system',body:'交回AI',meta:'{}'},buyer('[图片]',{msgType:'image'})]){
      const result=await f.prepare(question,[recommendation(),pending,boundary]);assert.equal(result.officialProduct,null,boundary.body+' '+question);
    }
  }
  assert.deepEqual(f.productCalls,[]);assert.deepEqual(f.cardCalls,[]);
});

test('queued, failed, cancelled, previews, incomplete receipts and cross-shop recommendation metadata cannot restore any old product',async t=>{
  const cases=[{delivery:'queued'},{delivery:'failed'},{delivery:'cancelled'},{delivery:undefined},{deliveryStatus:'sent',delivery:undefined},{sentAt:undefined},{sentAt:'invalid'},{remote:false},{officialRecommendation:false},{action:'handoff'},
    {productCard:{id:downId,accountId:'wx-b',status:5}},{productCard:{id:downId,status:5}},{productCard:{id:Number(downId),accountId:'wx-a',status:5}},{productCard:{id:'not-native',accountId:'wx-a',status:5}},{productCard:{id:downId,accountId:'wx-a',status:0}}];
  const f=fixture(t);
  for(const extra of cases){
    const history=[cottonCard(),buyer('[旧棉服截图]',{msgType:'image'}),recommendation(extra)];
    const result=await f.prepare('这件有M吗',history);
    assert.equal(result.productMatch?.status,'unmatched',JSON.stringify(extra));assert.equal(result.officialProduct,null);assert.deepEqual(result.officialProductEvidence,[]);
  }
  assert.deepEqual(f.productCalls,[]);assert.deepEqual(f.cardCalls,[]);assert.deepEqual(f.visionCalls,[]);
});

test('the shared receipt guard rejects partial sends even if text succeeded, and never accepts buyer-supplied or malformed metadata',()=>{
  const sent=recommendation(),snapshot=structuredClone(sent);
  assert.equal(sentRecommendationCard(sent,'wx-a').id,downId);assert.deepEqual(sent,snapshot);
  for(const extra of [{delivery:'queued',deliveredParts:1,sentAt:stamp},{delivery:'failed',deliveredParts:1,sentAt:stamp},{delivery:'cancelled',deliveredParts:1,sentAt:stamp}])assert.equal(sentRecommendationCard(recommendation(extra),'wx-a'),null);
  for(const message of [recommendation({}, {role:'buyer'}),recommendation({}, {role:'human'}),{role:'assistant',meta:'{bad json'},{role:'assistant',meta:null},recommendation({officialRecommendation:false,officialProductRecommendation:true})])assert.equal(sentRecommendationCard(message,'wx-a'),null);
  assert.equal(sentRecommendationCard(sent,'wx-b'),null);assert.equal(sentRecommendationCard(sent,undefined),null);
  const noAccount=recommendation({productCard:{id:downId,status:5}});assert.equal(sentRecommendationCard(noAccount,undefined),null);
});

test('recommendation identity must be refreshed; no read capability, off-sale status and stale or mismatched reads never reuse cotton',async t=>{
  const absent=fixture(t,{withoutReadProduct:true});const missing=await absent.prepare();assert.equal(missing.productMatch.status,'unmatched');assert.equal(missing.officialProduct,null);assert.deepEqual(absent.cardCalls,[]);
  const removed=fixture(t);removed.cards.get(downId).status=0;
  const result=await removed.prepare('衣长多少');assert.equal(result.productMatch.nativeProductId,downId);assert.equal(result.productMatch.availability.onSale,false);assert.equal(result.officialProduct,null);assert.deepEqual(result.officialProductEvidence,[]);
  for(const card of [{id:downId,accountId:'wx-b',status:5},{id:cottonId,accountId:'wx-a',status:5},{id:downId,accountId:'wx-a',status:5,isCurrent:()=>false}]){
    const f=fixture(t,{onRead:()=>card});await assert.rejects(f.prepare(),error=>error.status===409);assert.deepEqual(f.cardCalls,[]);
  }
  const offline=fixture(t,{onRead:()=>{throw Error('synthetic lookup failure');}});await assert.rejects(offline.prepare(),/synthetic lookup failure/);assert.deepEqual(offline.cardCalls,[]);
});

test('human and mandatory handoff boundaries still win, while a later buyer card or explicit SKU replaces a recommendation',async t=>{
  const f=fixture(t);
  for(const boundary of [{id:'human',role:'human',body:'人工已接管',meta:'{}'},{id:'system',role:'system',body:'人工已处理',meta:'{}'},{id:'wait',role:'assistant',body:'人工处理',meta:JSON.stringify({action:'handoff',handoffCategory:'manual',handoffBlocking:true})}]){
    const result=await f.prepare('衣长多少',[cottonCard(),recommendation(),boundary]);assert.equal(result.officialProduct,null);assert.deepEqual(result.officialProductEvidence,[]);
  }
  for(const question of ['衣长多少，我要人工','衣长多少，我要开发票','衣长多少，帮我改地址']){
    const result=await f.prepare(question);assert.equal(result.productMatch.status,'unmatched');assert.equal(result.officialProduct,null);
  }
  assert.deepEqual(f.productCalls,[]);
  const newerCard=await f.prepare('衣长多少',[recommendation(),cottonCard()]);assert.equal(newerCard.productMatch.productId,'cotton');assert.equal(f.cardCalls.length,1);assert.deepEqual(f.productCalls,[]);
  const typed=await f.prepare('款号49763衣长多少');assert.equal(typed.productMatch.productId,'cotton');assert.deepEqual(f.productCalls,[]);
});

test('an unconfirmed newer recommendation blocks a previous sent recommendation and later answers preserve the sent identity',async t=>{
  const f=fixture(t),sent=recommendation();
  const unconfirmed=await f.prepare('衣长多少',[cottonCard(),sent,recommendation({delivery:'queued'},{id:'queued-new'})]);assert.equal(unconfirmed.productMatch.status,'unmatched');assert.deepEqual(f.productCalls,[]);
  const laterAnswer={id:'answer',role:'assistant',body:'这款有M码。',meta:JSON.stringify({action:'answer',delivery:'sent'})};
  const result=await f.prepare('衣长多少',[cottonCard(),sent,buyer('这件有M吗'),laterAnswer]);assert.equal(result.officialProduct.nativeProductId,downId);assert.equal(f.productCalls.length,1);assert.deepEqual(f.cardCalls,[]);
});
