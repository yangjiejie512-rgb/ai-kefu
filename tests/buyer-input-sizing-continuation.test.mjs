import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {createBuyerInput} from '../server/buyer-input.mjs';
import {rememberVerifiedWechatLink} from '../server/buyer-links.mjs';

const stamp='2026-11-27T09:00:00.000Z',nativeA='10001797963132',nativeB='10001797963139';
const text=(id,body)=>({id,role:'buyer',body,meta:'{}'});
const card=(id,pid=nativeA)=>({id,role:'buyer',body:'[商品卡片] '+pid,meta:JSON.stringify({msgType:'product_share',productCard:{id:pid}})});
const wait=(id='wait',extra={})=>({id,role:'assistant',body:'请稍等，需要人工核实。',meta:JSON.stringify({action:'handoff',handoffCategory:'manual',handoffBlocking:false,...extra})});
const clarify=(extra={})=>({id:'size-clarify',role:'assistant',body:'请问您的体重是多少，喜欢宽松还是合身？',meta:JSON.stringify({action:'clarify',...extra})});

test('the reported height, later weight and pants-length concern remain together without a known product',async t=>{
  const f=fixture(t),history=[text('height','169高可以穿吗'),clarify(),text('weight','138斤')];
  const result=await f.prepare({question:'担心裤子短',history,currentMessages:[text('length','担心裤子短')]});
  assert.match(result.question,/169高可以穿吗/);assert.match(result.question,/138斤/);assert.match(result.question,/担心裤子短/);
  assert.equal(result.officialProduct,null);assert.equal(f.calls.length,0);
  const fresh=await f.prepare({question:'担心裤子短',history:[card('old-before-human'),{id:'old-boundary',role:'human',body:'之前已处理',meta:'{}'},...history]});
  assert.match(fresh.question,/169高可以穿吗/);assert.match(fresh.question,/138斤/);assert.equal(fresh.officialProduct,null);
});

test('product clarification retains sizing fragments and a supplied card resumes the length lookup',async t=>{
  const f=fixture(t),ask={id:'ask-product',role:'assistant',body:'您想问哪一款呢？发一下商品卡片或款号。',meta:JSON.stringify({action:'clarify',clarification:{kind:'product',question:'169高可以穿吗'}})};
  const history=[text('height','169高可以穿吗'),ask];
  const sizing=await f.prepare({question:'138斤\n担心裤子短',history});
  assert.match(sizing.question,/169高可以穿吗/);assert.match(sizing.question,/138斤/);
  const clarified={...ask,id:'ask-again',meta:JSON.stringify({action:'clarify',clarification:{kind:'product',question:sizing.question}})};
  const product=card('provided-card');
  const resumed=await f.prepare({question:product.body,history:[...history,text('weight','138斤'),text('length','担心裤子短'),clarified],currentMessages:[product]});
  assert.equal(resumed.officialProduct.nativeProductId,nativeA);assert.match(resumed.question,/169高可以穿吗/);assert.match(resumed.question,/138斤/);assert.match(resumed.question,/裤长/);
});

test('a same-shop known card is refreshed for colloquial pants-length concerns without reasking its identity',async t=>{
  const f=fixture(t),history=[card('known-card'),text('height','169高可以穿吗'),clarify(),text('weight','138斤')];
  const result=await f.prepare({question:'担心裤子短',history});
  assert.equal(result.officialProduct.nativeProductId,nativeA);assert.equal(result.productMatch.productId,'p-a');assert.equal(f.calls.length,1);
  assert.match(result.question,/169高可以穿吗/);assert.match(result.question,/138斤/);assert.match(result.question,/裤长/);
  const crossed=await f.prepare({question:'裤长够不够',history:[...history,{role:'human',body:'已接管',id:'boundary',meta:'{}'}]});
  assert.equal(crossed.officialProduct,null);assert.doesNotMatch(crossed.question,/169|138/);
});

function fixture(t,{withReadProduct=false}={}){
  const db=openStore(':memory:',false);t.after(()=>db.close());
  for(const [id,sku] of [['p-a','49763'],['p-b','49889']])db.prepare('INSERT INTO products(id,title,sku,created_at,updated_at) VALUES (?,?,?,?,?)').run(id,sku+' 外套',sku,stamp,stamp);
  for(const id of ['wx-a','wx-b'])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(id,'wechat',id,'','',stamp,stamp);
  const products=new Map([[nativeA,{type:'product',id:nativeA,accountId:'wx-a',title:'49763 外套',sku:'49763',status:5,url:'https://store.weixin.qq.com/shop/a/product-a'}],[nativeB,{type:'product',id:nativeB,accountId:'wx-a',title:'49889 外套',sku:'49889',status:5,url:'https://store.weixin.qq.com/shop/a/product-b'}]]);
  for(const item of products.values()){
    item.officialProductEvidence={source:'wechat-official-online-product',accountId:'wx-a',nativeProductId:item.id,body:'M适合90–110斤，XL适合130–150斤。'};
    db.prepare('INSERT INTO wechat_products VALUES (?,?,?,?,?,?,?)').run('wx-a',item.id,item.title,item.sku,'',5,stamp);
    rememberVerifiedWechatLink(db,{accountId:'wx-a',nativeProductId:item.id,url:item.url});
  }
  const calls=[],messages=new Map();
  const service=createBuyerInput({db,vision:{describe:async()=>assert.fail('no image expected')},readCard:async(cid,mid)=>{calls.push({cid,mid});return products.get(JSON.parse(messages.get(mid).meta).productCard.id);},...(withReadProduct?{readProduct:async(aid,pid)=>{calls.push({aid,pid});return products.get(pid);}}:{})});
  const prepare=options=>{for(const message of [...(options.history||[]),...(options.currentMessages||[])])messages.set(message.id,message);return service.prepare({question:'你就会这句？',history:[],currentMessages:[],conversationId:'conversation-a',accountId:'wx-a',...options});};
  return {products,calls,prepare};
}

test('a nonblocking manual wait can resume a specific unanswered sizing question on the same card',async t=>{
  const f=fixture(t),history=[card('main'),text('size','我140斤穿多大码？'),wait()];
  for(const question of ['你就会这句？','别复读了','那你说啊','那穿几加？','XL']){
    const result=await f.prepare({question,history,currentMessages:[text('current',question)]});
    assert.match(result.question,/我140斤穿多大码/);assert.ok(result.question.endsWith(question));
    assert.equal(result.productMatch.productId,'p-a');assert.equal(result.officialProduct.nativeProductId,nativeA);assert.equal(result.officialProductEvidence.length,1);
  }
  assert.equal(f.calls.length,5);
});

test('sizing clarifications retain the original question and later height and weight fragments',async t=>{
  const f=fixture(t),history=[card('main'),text('size','这件穿多大码？'),clarify(),text('weight','140斤'),wait()];
  const result=await f.prepare({question:'我身高160厘米',history});
  assert.match(result.question,/这件穿多大码/);assert.match(result.question,/140斤/);assert.match(result.question,/160厘米/);assert.equal(result.productMatch.productId,'p-a');
  const structured=await f.prepare({question:'140斤',history:[card('main'),clarify({clarification:{kind:'sizing',question:'这件穿多大码？'}})]});
  assert.match(structured.question,/这件穿多大码/);assert.match(structured.question,/140斤/);assert.equal(structured.officialProduct.nativeProductId,nativeA);
});

test('completed sizing answers and ordinary old cards never revive an old buyer weight',async t=>{
  const f=fixture(t);
  for(const history of [[card('main'),text('old-size','我140斤穿多大码？'),{id:'answer',role:'assistant',body:'XL可参考',meta:JSON.stringify({action:'answer'})}],[card('main')],[card('main'),text('old-size','我140斤穿多大码？'),{id:'answer',role:'assistant',body:'XL可参考',meta:JSON.stringify({action:'answer'})},wait()]]){
    const result=await f.prepare({history});assert.equal(result.question,'你就会这句？');assert.equal(result.officialProduct,null);
  }
  assert.equal(f.calls.length,0);
});

test('real handoff, buyer manual requests, invoice and after-sales boundaries are never relaxed',async t=>{
  const f=fixture(t),base=[card('main'),text('size','我140斤穿多大码？')];
  for(const boundary of [wait('blocking',{handoffBlocking:true}),wait('invoice',{handoffCategory:'invoice'}),wait('aftersales',{handoffCategory:'after-sales'}),wait('trained',{trainingRuleId:'owner-rule'}),{id:'human',role:'human',body:'已接管',meta:'{}'},{id:'system',role:'system',body:'切换接待',meta:'{}'},text('manual','给我转人工'),text('refund','我要退款'),text('invoice','我要发票')]){
    const result=await f.prepare({history:[...base,boundary,wait('last')]});
    assert.equal(result.officialProduct,null,boundary.id);assert.equal(result.question,'你就会这句？',boundary.id);
  }
  for(const question of ['你就会这句？我要退款','你们有病，给我改地址','说人话，开票','给我转人工']){
    const result=await f.prepare({question,history:[...base,wait()]});assert.equal(result.question,question);assert.equal(result.officialProduct,null);
  }
});

test('new business questions, cards, links, SKUs and explicit product switches cut the pending sizing scope',async t=>{
  const f=fixture(t),base=[card('main'),text('size','我140斤穿多大码？'),wait()];
  for(const boundary of [card('new-card',nativeB),text('new-link','https://store.weixin.qq.com/shop/a/product-b'),text('sku','款号49889'),text('switch','换一款'),text('price','多少钱？'),text('business','衣服破了')]){
    const result=await f.prepare({history:[...base,boundary]});assert.equal(result.question,'你就会这句？');assert.equal(result.officialProduct,null,boundary.id);
  }
  for(const question of ['今天天气怎么样','搭配什么好看','多少钱','腰围多少']){
    const result=await f.prepare({question,history:base});assert.equal(result.question,question);assert.equal(result.question.includes('140斤'),false);
  }
  // A newer card before a wait must not inherit a question about the old card.
  const switched=await f.prepare({history:[card('main'),text('size','我140斤穿多大码？'),card('new-card',nativeB),wait()]});
  assert.equal(switched.question,'你就会这句？');assert.equal(switched.officialProduct,null);
});

test('same-shop authenticated links retain sizing context but another shop cannot reuse it',async t=>{
  const f=fixture(t,{withReadProduct:true}),url=f.products.get(nativeA).url,history=[text('link',url),text('size','我140斤穿多大码？'),wait()];
  const result=await f.prepare({history});assert.match(result.question,/140斤/);assert.equal(result.officialProduct.nativeProductId,nativeA);
  const outside=await f.prepare({history,accountId:'wx-b'});assert.equal(outside.question,'你就会这句？');assert.equal(outside.officialProduct,null);assert.equal(f.calls.length,1);
});

test('current attachments and product selection always outrank an older unanswered sizing question',async t=>{
  const f=fixture(t),history=[card('main'),text('size','我140斤穿多大码？'),wait()],next=card('current',nativeB);
  const result=await f.prepare({question:next.body,history,currentMessages:[next]});
  assert.equal(result.question,next.body);assert.equal(result.officialProduct.nativeProductId,nativeB);assert.equal(result.question.includes('140斤'),false);
  const explicit=await f.prepare({question:'款号49889穿多大',history});assert.equal(explicit.productMatch.productId,'p-b');assert.equal(explicit.officialProduct,null);assert.equal(explicit.question.includes('140斤'),false);
});

test('marked emotion clarifications can be skipped only when a real unresolved sizing request remains',async t=>{
  const f=fixture(t),calm={id:'calm',role:'assistant',body:'我在认真看，请告诉我您具体想确认什么。',meta:JSON.stringify({action:'clarify',emotionOnly:true})};
  const base=[card('main'),text('size','我90斤穿多大码？'),wait(),text('frustrated','你就会这句？'),calm];
  const result=await f.prepare({question:'你告诉我',history:base});
  assert.match(result.question,/我90斤穿多大码/);assert.ok(result.question.endsWith('你告诉我'));assert.equal(result.officialProduct.nativeProductId,nativeA);
  for(const history of [
    [card('main'),text('insult','你们是不是有病啊'),calm],
    [card('main'),text('size','我90斤穿多大码？'),{id:'answered',role:'assistant',body:'M码供参考。',meta:JSON.stringify({action:'answer'})},text('insult','你们是不是有病啊'),calm],
    [...base.slice(0,-1),{...calm,meta:JSON.stringify({action:'clarify'})}],
    [...base.slice(0,-1),{id:'human',role:'human',body:'已接管',meta:'{}'},calm],
    [...base.slice(0,-1),card('new-card',nativeB),calm],
    [...base.slice(0,-1),text('refund','给我退款'),calm],
  ]){
    const blocked=await f.prepare({question:'你告诉我',history});assert.equal(blocked.question,'你告诉我');assert.equal(blocked.officialProduct,null);
  }
});

test('separate weight and size-request messages survive repeated soft waits and marked emotion clarifications',async t=>{
  const f=fixture(t),emotion={id:'emotion',role:'assistant',body:'请直接告诉我想确认什么。',meta:JSON.stringify({action:'clarify',emotionOnly:true})};
  for(const tail of [[wait()],[wait(),emotion,wait('again',{reason:'当前资料需要进一步核实。'})],[wait(),emotion,text('repeat','到底穿多大'),wait('again')]]){
    const result=await f.prepare({question:'你告诉我',history:[card('main'),text('weight','我90斤'),text('size','穿多大'),...tail]});
    assert.match(result.question,/90斤/);assert.match(result.question,/穿多大/);assert.equal(result.officialProduct.nativeProductId,nativeA);
  }
  for(const boundary of [{id:'answered',role:'assistant',body:'M可参考',meta:JSON.stringify({action:'answer'})},{id:'human',role:'human',body:'已接管',meta:'{}'},card('new-card',nativeB)]){
    const result=await f.prepare({question:'你告诉我',history:[card('main'),text('weight','我90斤'),boundary,text('size','穿多大'),wait()]});
    assert.equal(result.question.includes('90斤'),false,boundary.id);
  }
});
