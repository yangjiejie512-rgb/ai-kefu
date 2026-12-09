import test from'node:test';
import assert from'node:assert/strict';
import {openStore,now}from'../server/store.mjs';
import {createBuyerInput}from'../server/buyer-input.mjs';
import {makePreview}from'../server/assistant.mjs';
import {productClarification}from'../server/conversation-routing.mjs';
import {formatOfficialProductEvidence}from'../server/wechat/product-evidence.mjs';
import {immediateHandoffCategory}from'../shared/reception-policy.mjs';
const aid='image-accessory-shop',nativeA='10001673307382',nativeB='10001668552395',original='请问衣服发货时直接带围巾不';
const text=(id,body)=>({id,role:'buyer',body,meta:'{}'});
const image=(id='picture')=>({id,role:'buyer',body:'[买家发送了图片]',meta:JSON.stringify({remote:true,msgType:'image'})});
function fixture(t){
  const db=openStore(':memory:',false),stamp=now(),reads=[],visionCalls=[],state={refs:[],request:'',returnedAccount:aid,error:false};t.after(()=>db.close());
  db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(aid,'wechat','截图引用隔离店','','',stamp,stamp);
  for(const [localId,pid,sku]of [['local-a',nativeA,'49763'],['local-b',nativeB,'49889']]){
    db.prepare('INSERT INTO products(id,title,sku,created_at,updated_at)VALUES(?,?,?,?,?)').run(localId,sku+' 外套',sku,stamp,stamp);
    db.prepare('INSERT INTO wechat_products VALUES(?,?,?,?,?,?,?)').run(aid,pid,sku+' 外套',sku,'',5,stamp);
  }
  const service=createBuyerInput({db,vision:{describe:async(cid,mid)=>{visionCalls.push({cid,mid});return {messageId:mid,summary:'买家发来一张衣服截图。',text:'',buyerRequest:state.request,productRefs:state.refs,warnings:[]};}},readCard:()=>assert.fail('A screenshot cannot be turned into a received product card'),readProduct:async(accountId,pid)=>{
    reads.push({accountId,pid});if(state.error)throw Error('synthetic lookup failure');const fetchedAt=now(),product={product_id:pid,title:(pid===nativeA?'49763':'49889')+' 外套',spu_code:pid===nativeA?'49763':'49889',status:5,attrs:[{attr_key:'包装清单',attr_value:'衣服一件，围巾一条'}],size_chart:{enable:false},skus:[],desc_info:{desc:'包装清单：衣服一件，围巾一条'}};
    return {id:pid,type:'product',accountId:state.returnedAccount,title:product.title,sku:product.spu_code,status:5,
      officialProduct:{accountId:state.returnedAccount,nativeProductId:pid,status:5,dataType:1,fetchedAt},officialProductEvidence:formatOfficialProductEvidence({accountId:state.returnedAccount,verifiedAccountId:state.returnedAccount,nativeProductId:pid,product,fetchedAt})};
  }});
  const prompt=(question=original)=>({id:'pending-product',role:'assistant',body:'您想咨询哪一款呢？发一下商品卡片或款号，我再查这款资料。',meta:JSON.stringify(productClarification({question}))});
  const prepare=options=>service.prepare({question:image().body,history:[text('original-question',original),prompt()],currentMessages:[image()],conversationId:'image-accessory-conversation',accountId:aid,...options});
  return {db,state,reads,visionCalls,prepare,prompt};
}

test('one unlabelled picture after a product clarification retains the inclusion question and asks for a native card',async t=>{
  const f=fixture(t),result=await f.prepare();assert.equal(result.question,original);assert.equal(result.productMatch,null);assert.equal(result.officialProduct,null);assert.equal(result.buyerMediaEvidence.length,1);assert.equal(f.reads.length,0);
  const reply=await makePreview({db:f.db,accountId:aid,question:result.question,productMatch:result.productMatch,buyerMediaEvidence:result.buyerMediaEvidence,buyerLinkEvidence:result.buyerLinkEvidence,apiKey:'synthetic',fetchImpl:()=>assert.fail('Product identity must be clarified before a model call')});
  assert.equal(reply.action,'clarify');assert.match(reply.reply,/商品卡片|款号|链接/);assert.doesNotMatch(reply.reply,/人工|稍等/);
});
test('a picture explicitly labelled with a native WeChat product ID triggers a fresh same-shop lookup',async t=>{
  const f=fixture(t);f.state.refs=['商品ID：'+nativeA];const result=await f.prepare();assert.equal(result.question,original);assert.deepEqual(f.reads,[{accountId:aid,pid:nativeA}]);assert.equal(result.officialProduct.nativeProductId,nativeA);assert.match(result.officialProductEvidence[0].body,/围巾一条/);
  assert.equal(result.buyerLinkEvidence[0].source,'official-product-image-reference');assert.equal(result.buyerLinkEvidence[0].productId,nativeA);
});
test('several labelled native IDs remain ambiguous and never choose one by order',async t=>{
  const f=fixture(t);f.state.refs=['商品ID：'+nativeA,'商品ID：'+nativeB];const result=await f.prepare();assert.equal(result.productMatch.status,'ambiguous');assert.equal(result.officialProduct,null);assert.deepEqual(f.reads,[]);assert.notEqual(result.question,original);
});
test('a failed native lookup preserves the unbound pending question without inventing product facts',async t=>{
  const f=fixture(t);f.state.refs=['商品ID：'+nativeA];f.state.error=true;const result=await f.prepare();assert.equal(result.question,original);assert.equal(result.productMatch.status,'unmatched');assert.equal(result.officialProduct,null);assert.deepEqual(result.officialProductEvidence,[]);
});
test('a foreign-shop response to the labelled native ID is rejected',async t=>{
  const f=fixture(t);f.state.refs=['商品ID：'+nativeA];f.state.returnedAccount='foreign-shop';await assert.rejects(f.prepare(),error=>error.status===409);
});
test('new image buyer requests and typed business questions do not inherit the old inclusion question',async t=>{
  const f=fixture(t);f.state.request='帮我开发票';const request=await f.prepare();assert.equal(request.question.includes(original),false);assert.equal(immediateHandoffCategory(request.question),'invoice');
  f.state.request='';const current=image(),question=current.body+'\n这款面料是什么';const material=await f.prepare({question,currentMessages:[current,text('new-question','这款面料是什么')]});assert.equal(material.question,question);assert.equal(material.question.includes(original),false);
});
test('human, system, completed answers and multiple pictures stop image-only pending question recovery',async t=>{
  const f=fixture(t);
  for(const boundary of [{role:'human',body:'人工已经处理',meta:'{}'},{role:'system',body:'已交回 AI',meta:'{}'},{role:'assistant',body:'已回答',meta:JSON.stringify({action:'answer'})},{role:'assistant',body:'需要人工',meta:JSON.stringify({action:'handoff',handoffBlocking:true})}]){
    const result=await f.prepare({history:[text('question',original),f.prompt(),{id:'boundary',...boundary}]});assert.equal(result.question.includes(original),false);
  }
  const first=image('one'),second=image('two'),multiple=await f.prepare({question:first.body+'\n'+second.body,currentMessages:[first,second]});assert.equal(multiple.question.includes(original),false);
});
test('an explicitly bound earlier SKU can continue only when the picture identifies that same item',async t=>{
  const f=fixture(t),bound='款号49763，发货带围巾不',history=[text('bound',bound),f.prompt(bound)];
  f.state.refs=['商品ID：'+nativeB];const other=await f.prepare({history});assert.equal(other.question.includes(bound),false);assert.equal(other.productMatch.productId,'local-b');
  f.state.refs=['商品ID：'+nativeA];const same=await f.prepare({history});assert.equal(same.question,bound);assert.equal(same.productMatch.productId,'local-a');
});
