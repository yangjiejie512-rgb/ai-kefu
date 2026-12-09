import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {createBuyerInput} from '../server/buyer-input.mjs';
import {rememberVerifiedWechatLink} from '../server/buyer-links.mjs';
import {applicableKnowledge} from '../server/knowledge-scope.mjs';
import {buyerOrderChoiceReply} from '../shared/buyer-order-selection.mjs';

const stamp='2026-11-27T07:00:00.000Z',nativeA='10001797963132',nativeB='10001797963139';
const text=(id,body)=>({id,role:'buyer',body,meta:'{}'});
const card=(id,pid=nativeA)=>({id,role:'buyer',body:'[商品卡片] '+pid,meta:JSON.stringify({remote:true,msgType:'product_share',productCard:{id:pid}})});
const clarify=(question='我100斤穿多大码？',extra={})=>({id:'clarify',role:'assistant',body:'请发一下您要咨询的商品卡片。',meta:JSON.stringify({action:'clarify',clarification:{kind:'product',question},...extra})});
const missingOrder=()=>({id:'missing-order',role:'assistant',body:'这次查询范围内暂未找到对应订单。您大概哪天下单、买的哪款？',meta:buyerOrderChoiceReply({mode:'ai-logistics',question:'我的订单还没发货，查一下',accountId:'wx-a',discovery:{checkedAt:stamp,searchComplete:true,truncated:false,orders:[]}})});

function fixture(t,{withReadProduct=false}={}){
  const db=openStore(':memory:',false);t.after(()=>db.close());
  for(const [id,sku] of [['p-a','49763'],['p-b','49889']])db.prepare('INSERT INTO products(id,title,sku,created_at,updated_at) VALUES (?,?,?,?,?)').run(id,sku+' 外套',sku,stamp,stamp);
  for(const id of ['wx-a','wx-b'])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(id,'wechat',id,'','',stamp,stamp);
  const cards=new Map([[nativeA,{type:'product',id:nativeA,accountId:'wx-a',title:'49763 外套',sku:'49763',status:5,url:'https://store.weixin.qq.com/shop/a/product-a'}],[nativeB,{type:'product',id:nativeB,accountId:'wx-a',title:'49889 外套',sku:'49889',status:5,url:'https://store.weixin.qq.com/shop/a/product-b'}]]);
  for(const value of cards.values()){db.prepare('INSERT INTO wechat_products VALUES (?,?,?,?,?,?,?)').run('wx-a',value.id,value.title,value.sku,'',5,stamp);rememberVerifiedWechatLink(db,{accountId:'wx-a',nativeProductId:value.id,url:value.url});}
  const readCalls=[],productCalls=[],messages=new Map(),service=createBuyerInput({db,vision:{describe:async()=>assert.fail('no image lookup')},readCard:async(cid,mid)=>{readCalls.push({cid,mid});return cards.get(JSON.parse(messages.get(mid).meta).productCard.id);},...(withReadProduct?{readProduct:async(aid,pid)=>{productCalls.push({aid,pid});return cards.get(pid);}}:{})});
  const prepare=options=>{for(const message of [...(options.history||[]),...(options.currentMessages||[])])messages.set(message.id,message);return service.prepare({history:[],currentMessages:[],conversationId:'conversation-a',accountId:'wx-a',...options});};
  const supplement=(history=[clarify()],value=card('new-card'))=>prepare({question:value.body,history,currentMessages:[value]});
  return {db,cards,readCalls,productCalls,prepare,supplement};
}

test('a native product card resumes the unresolved sizing question instead of its card ID',async t=>{
  const f=fixture(t),result=await f.supplement();
  assert.equal(result.question,'我100斤穿多大码？');assert.equal(result.productMatch.productId,'p-a');assert.equal(result.question.includes(nativeA),false);
});

test('a new product card cannot resume an earlier empty order search through its natural product wording',async t=>{
  const f=fixture(t),value=card('new-product');
  const result=await f.prepare({question:value.body+'\n这款',history:[text('old-order','我的订单还没发货，查一下'),missingOrder()],currentMessages:[value,text('this-item','这款')]});
  assert.equal(result.productMatch.productId,'p-a');assert.equal(result.officialProduct.nativeProductId,nativeA);
  assert.doesNotMatch(result.question,/我的订单|查一下|哪天下单/);
});

test('a new card and this-item supplement inherit the latest genuine product question after an old order search',async t=>{
  const f=fixture(t),value=card('new-product');
  const stockQuestion='我想要这款，下单后什么时候能发货';
  const history=[text('old-order','我的订单还没发货，查一下'),missingOrder(),text('dispatch',stockQuestion),
    {id:'stock-clarification',role:'assistant',body:'请发一下您要咨询的商品卡片和规格。',meta:{mode:'product-stock',action:'clarify',clarification:{kind:'product-stock',question:stockQuestion}}}];
  const dispatch=await f.prepare({question:value.body+'\n这款',history,currentMessages:[value,text('this-item','这款')]});
  assert.match(dispatch.question,/下单后什么时候能发货/);assert.doesNotMatch(dispatch.question,/我的订单|查一下/);
  const optionsHistory=[...history,text('color','米白色'),{id:'choose-color',role:'assistant',body:'您想看哪款商品？请发商品卡片。',meta:{action:'clarify'}},
    text('colors','有什么颜色'),{id:'which-product',role:'assistant',body:'您想看哪款商品？请发商品卡片。',meta:{action:'clarify'}}];
  const colors=await f.prepare({question:value.body+'\n这款',history:optionsHistory,currentMessages:[value,text('this-item','这款')]});
  assert.match(colors.question,/有什么颜色/);assert.doesNotMatch(colors.question,/我的订单|下单后什么时候能发货|查一下/);
});

test('short restock questions retain only their current scoped product and freshly verify the shop',async t=>{
  const f=fixture(t);f.cards.get(nativeA).officialProductEvidence=evidence();
  const stock={id:'stock',role:'assistant',body:'米白色L目前缺货。',meta:{mode:'product-stock',action:'answer',productStock:{inquiry:'stock',selectionContext:{accountId:'wx-a',nativeProductId:nativeA}},clarification:{kind:'product-stock',question:'米白色L有现货吗'}}};
  const history=[card('current-product'),stock];
  const result=await f.prepare({question:'撒时候有',history});
  assert.equal(result.question,'撒时候有');assert.equal(result.officialProduct.nativeProductId,nativeA);assert.deepEqual(f.readCalls,[{cid:'conversation-a',mid:'current-product'}]);
  const foreign=await f.prepare({question:'撒时候有',history,accountId:'wx-b'});
  assert.equal(foreign.officialProduct,null);
  assert.deepEqual(f.readCalls,[{cid:'conversation-a',mid:'current-product'}],'A foreign stock state must be rejected before reading its card');
  const stopped=await f.prepare({question:'撒时候有',history:[...history,{id:'handoff',role:'human',body:'已接管'}]});assert.equal(stopped.officialProduct,null);
});

test('a verified product link and a short reference can complete a product clarification',async t=>{
  const f=fixture(t),url=f.cards.get(nativeA).url;
  for(const question of [url,'就是这款 '+url]){const result=await f.prepare({question,history:[clarify()],currentMessages:[text('link',question)]});assert.match(result.question,/我100斤穿多大码/);assert.equal(result.productMatch.productId,'p-a');}
  const value=card('native'),result=await f.prepare({question:value.body+'\n就是这款',history:[clarify()],currentMessages:[value,text('reference','就是这款')]});
  assert.match(result.question,/我100斤穿多大码/);assert.equal(result.question.includes(nativeA),false);
});

test('a current business question accompanying the card replaces the pending sizing question',async t=>{
  const f=fixture(t),value=card('new-card'),question=value.body+'\n这款面料是什么？';
  const result=await f.prepare({question,history:[clarify()],currentMessages:[value,text('new-topic','这款面料是什么？')]});
  assert.equal(result.question,question);assert.equal(result.question.includes('100斤'),false);
});

test('answered questions, human handoffs and system changes cannot be resurrected by a later card',async t=>{
  const f=fixture(t);
  for(const boundary of [
    {id:'answer',role:'assistant',body:'推荐M码。',meta:JSON.stringify({action:'answer'})},
    {id:'handoff',role:'assistant',body:'请人工处理。',meta:JSON.stringify({action:'handoff',handoffBlocking:true})},
    {id:'human',role:'human',body:'已处理',meta:'{}'},
    {id:'system',role:'system',body:'已交回AI',meta:'{}'},
    {id:'other-clarify',role:'assistant',body:'您身高多少？',meta:JSON.stringify({action:'clarify'})},
  ]){const result=await f.supplement([clarify(),boundary]);assert.equal(result.question.includes('100斤'),false,boundary.id);}
});

test('intervening new questions or product references cut off a pending question',async t=>{
  const f=fixture(t);
  for(const boundary of [text('new-business','多少钱？'),text('new-refund','我要退货'),text('new-product-switch','换个款'),text('new-sku','款号49889'),card('new-product',nativeB),text('new-link','https://store.weixin.qq.com/shop/a/other')]){
    const result=await f.supplement([clarify(),boundary]);assert.equal(result.question.includes('100斤'),false,boundary.body);
  }
});

const evidence=(nativeProductId=nativeA,accountId='wx-a')=>({source:'wechat-product-api',accountId,nativeProductId,body:'官方商品规格：尺码M，胸围105厘米。'});

test('same-shop product evidence is returned as an array with a bound official identity',async t=>{
  const f=fixture(t);f.cards.get(nativeA).officialProductEvidence=evidence();
  const result=await f.supplement();assert.equal(result.officialProduct.accountId,'wx-a');assert.equal(result.officialProduct.nativeProductId,nativeA);assert.equal(result.officialProduct.status,5);assert.deepEqual(result.officialProductEvidence,[evidence()]);
  f.cards.get(nativeA).officialProductEvidence=[evidence()];assert.deepEqual((await f.supplement()).officialProductEvidence,[evidence()]);
});

test('verified current-shop links fetch fresh official evidence and resume sizing without image APIs',async t=>{
  const f=fixture(t,{withReadProduct:true}),value=f.cards.get(nativeA);value.officialProductEvidence=evidence();
  const result=await f.prepare({question:value.url,history:[clarify()],currentMessages:[text('link',value.url)]});
  assert.deepEqual(f.productCalls,[{aid:'wx-a',pid:nativeA}]);assert.deepEqual(result.officialProductEvidence,[evidence()]);assert.match(result.question,/100斤/);assert.equal(result.productMatch.productId,'p-a');
  const outside=await f.prepare({question:value.url,accountId:'wx-b'});assert.equal(outside.productMatch.status,'unreadable-link');assert.equal(outside.officialProduct,null);assert.deepEqual(outside.officialProductEvidence,[]);assert.equal(f.productCalls.length,1);
});

test('fresh link product identity replaces a stale local SKU mapping rather than mixing knowledge',async t=>{
  const f=fixture(t,{withReadProduct:true}),value=f.cards.get(nativeA);value.title='49889 外套';value.sku='49889';value.officialProductEvidence=evidence();
  const result=await f.prepare({question:value.url,history:[clarify()],currentMessages:[text('link',value.url)]});
  assert.equal(result.productMatch.productId,'p-b');assert.equal(result.buyerLinkEvidence[0].matchedProductId,'p-b');assert.equal(result.officialProduct.sku,'49889');
});

test('conflicting current products exclude official facts and never revive an old pending question',async t=>{
  const f=fixture(t),first=card('a'),second=card('b',nativeB);f.cards.get(nativeA).officialProductEvidence=evidence();f.cards.get(nativeB).officialProductEvidence=evidence(nativeB);
  const result=await f.prepare({question:first.body+'\n'+second.body,history:[clarify()],currentMessages:[first,second]});
  assert.equal(result.productMatch.status,'ambiguous');assert.equal(result.officialProduct,null);assert.deepEqual(result.officialProductEvidence,[]);assert.equal(result.question.includes('100斤'),false);
});

test('cross-shop, changed-native-ID and malformed official evidence cannot enter a buyer answer',async t=>{
  for(const invalid of [evidence(nativeA,'wx-b'),evidence(nativeB),{body:'unscoped facts'}]){
    const f=fixture(t);f.cards.get(nativeA).officialProductEvidence=invalid;await assert.rejects(f.supplement(),error=>error.status===409);
  }
  const f=fixture(t,{withReadProduct:true}),value=f.cards.get(nativeA);value.accountId='wx-b';
  await assert.rejects(f.prepare({question:value.url}),error=>error.status===409);
});

test('readProduct without accountId requires scoped evidence and unsold cards expose no official facts',async t=>{
  const f=fixture(t,{withReadProduct:true}),value=f.cards.get(nativeA);delete value.accountId;value.officialProductEvidence=evidence();
  const result=await f.prepare({question:value.url});assert.equal(result.officialProduct.accountId,'wx-a');assert.deepEqual(result.officialProductEvidence,[evidence()]);
  delete value.officialProductEvidence;await assert.rejects(f.prepare({question:value.url}),error=>error.status===409);
  value.accountId='wx-a';value.status=0;value.officialProductEvidence=evidence();const unsold=await f.supplement();assert.equal(unsold.officialProduct,null);assert.deepEqual(unsold.officialProductEvidence,[]);
});

test('a current card and its verified link share one official product lookup',async t=>{
  const f=fixture(t,{withReadProduct:true}),value=f.cards.get(nativeA),native=card('card-a');value.officialProductEvidence=evidence();
  const result=await f.prepare({question:native.body+'\n'+value.url,currentMessages:[native,text('link',value.url)]});
  assert.equal(f.readCalls.length,1);assert.equal(f.productCalls.length,0);assert.deepEqual(result.officialProductEvidence,[evidence()]);assert.equal(result.productMatch.productId,'p-a');
});

test('buyer measurements supplied after clarification are retained',async t=>{
  const f=fixture(t),result=await f.supplement([clarify('这件穿多大码？'),text('weight','我体重100斤'),text('height','身高160厘米')]);
  assert.match(result.question,/这件穿多大码/);assert.match(result.question,/100斤/);assert.match(result.question,/160厘米/);
});

test('a different product card does not inherit a pending question explicitly bound to the old SKU',async t=>{
  const f=fixture(t),result=await f.supplement([clarify('款号49763，100斤穿多大码？')],card('new-b',nativeB));
  assert.equal(result.question.includes('100斤'),false);assert.equal(result.productMatch.productId,'p-b');
  const same=await f.supplement([clarify('款号49763，100斤穿多大码？')]);assert.match(same.question,/100斤/);assert.equal(same.productMatch.productId,'p-a');
});

test('completed older products do not override a newer unbound product clarification',async t=>{
  const f=fixture(t),history=[card('old-a'),{id:'old-answer',role:'assistant',body:'已回答旧款',meta:JSON.stringify({action:'answer'})},text('new-request','另一款我100斤穿多大码？'),clarify('另一款我100斤穿多大码？')];
  const result=await f.supplement(history,card('new-b',nativeB));assert.match(result.question,/100斤/);assert.equal(result.productMatch.productId,'p-b');assert.equal(result.question.includes(nativeA),false);
});

test('legacy natural product clarifications can resume a clear unanswered question',async t=>{
  const f=fixture(t),legacy={id:'legacy',role:'assistant',body:'请发一下商品链接，您问的是哪款呢？',meta:JSON.stringify({action:'clarify'})};
  const result=await f.supplement([text('size','我100斤穿什么码？'),legacy]);assert.match(result.question,/我100斤穿什么码/);
  const generic=await f.supplement([text('old','我100斤穿什么码？'),{...legacy,body:'请问您具体需要什么？'}]);assert.equal(generic.question.includes('100斤'),false);
});

test('unknown links keep their unresolved product status and never use an older product',async t=>{
  const f=fixture(t),url='https://v.douyin.com/unknown/',result=await f.prepare({question:url,history:[card('old-a'),clarify()],currentMessages:[text('new-link',url)]});
  assert.equal(result.productMatch.status,'unreadable-link');assert.notEqual(result.productMatch.productId,'p-a');assert.match(result.question,/100斤/);
});

test('history/current duplicates and malformed clarification metadata do not duplicate or invent questions',async t=>{
  const f=fixture(t),value=card('same'),result=await f.prepare({question:value.body,history:[clarify(),value],currentMessages:[value]});
  assert.equal(result.question,'我100斤穿多大码？');assert.equal(f.readCalls.length,1);
  for(const question of [null,42,'','长'.repeat(6001)]){const malformed=await f.supplement([clarify(question)]);assert.equal(malformed.question.includes('100斤'),false);}
});

test('follow-up attributes reverify the latest native card even without any local product row',async t=>{
  const f=fixture(t),value=f.cards.get(nativeA);value.sku='04325';value.title='04325 棉服';value.officialProductEvidence=evidence();
  const history=[text('old-size','我100斤穿多大码？'),card('official-card'),{id:'answered',role:'assistant',body:'M码供参考。',meta:JSON.stringify({action:'answer'})}];
  for(const question of ['那腰围呢','领子是什么样的？','那这件穿多大？','这个呢']){
    const result=await f.prepare({question,history});assert.equal(result.question,question);assert.equal(result.productMatch.status,'unmatched');assert.equal(result.officialProduct.nativeProductId,nativeA);assert.deepEqual(result.officialProductEvidence,[evidence()]);assert.equal(result.question.includes('100斤'),false);
  }
  assert.equal(f.readCalls.length,4);
});

test('an unmapped but previously authenticated product URL can supply fresh official online facts',async t=>{
  const f=fixture(t,{withReadProduct:true}),value=f.cards.get(nativeA);value.sku='04325';value.title='04325 棉服';value.officialProductEvidence=evidence();
  f.db.prepare('UPDATE wechat_products SET sku=?,title=? WHERE account_id=? AND product_id=?').run(value.sku,value.title,'wx-a',nativeA);
  const first=await f.prepare({question:value.url,history:[clarify()],currentMessages:[text('link',value.url)]});
  assert.equal(first.productMatch.status,'unmatched');assert.equal(first.officialProduct.nativeProductId,nativeA);assert.deepEqual(first.officialProductEvidence,[evidence()]);assert.match(first.question,/100斤/);
  const followup=await f.prepare({question:'那腰围呢',history:[text('verified-link',value.url),{id:'answered',role:'assistant',body:'已回答尺码',meta:JSON.stringify({action:'answer'})}]});
  assert.equal(followup.question,'那腰围呢');assert.equal(followup.productMatch.status,'unmatched');assert.equal(followup.officialProduct.nativeProductId,nativeA);assert.equal(f.productCalls.length,2);
});

test('historical product use stops at human, system, handoff and uncertain new-product boundaries',async t=>{
  const f=fixture(t);f.cards.get(nativeA).officialProductEvidence=evidence();
  for(const boundary of [
    {id:'human',role:'human',body:'已接管',meta:'{}'},
    {id:'system',role:'system',body:'已交回AI',meta:'{}'},
    {id:'handoff',role:'assistant',body:'请人工核实',meta:JSON.stringify({action:'handoff'})},
    clarify('想看另一款的尺码'),text('switch','换个款'),text('sku','款号49889'),text('unknown','https://store.weixin.qq.com/shop/a/unknown'),
    {id:'image',role:'buyer',body:'[买家发送了图片]',meta:JSON.stringify({msgType:'image'})},
  ]){
    const result=await f.prepare({question:'腰围多少？',history:[card('old-a'),boundary]});assert.equal(result.officialProduct,null,boundary.id);assert.deepEqual(result.officialProductEvidence,[],boundary.id);
  }
  assert.equal(f.readCalls.length,0);assert.equal(f.productCalls.length,0);
});

test('a later native card wins over older cards and revalidates its own store association',async t=>{
  const f=fixture(t);f.cards.get(nativeA).officialProductEvidence=evidence();f.cards.get(nativeB).officialProductEvidence=evidence(nativeB);
  const history=[card('old-a'),{id:'answer-a',role:'assistant',body:'已答旧款',meta:JSON.stringify({action:'answer'})},card('new-b',nativeB),{id:'answer-b',role:'assistant',body:'已答新款',meta:JSON.stringify({action:'answer'})}];
  const result=await f.prepare({question:'那腰围呢',history});assert.equal(result.productMatch.productId,'p-b');assert.equal(result.officialProduct.nativeProductId,nativeB);assert.deepEqual(f.readCalls,[{cid:'conversation-a',mid:'new-b'}]);
  await assert.rejects(f.prepare({question:'腰围多少',history,accountId:'wx-b'}),error=>error.status===409);
});

test('new current product inputs and obvious social questions do not query an old native card',async t=>{
  const f=fixture(t),history=[card('old-a'),{id:'answer',role:'assistant',body:'已答',meta:JSON.stringify({action:'answer'})}];
  for(const question of ['你好','谢谢','你是谁','今天心情很好','另一款腰围多少','款号49889的腰围多少','https://store.weixin.qq.com/shop/a/unknown']){
    const result=await f.prepare({question,history});assert.equal(result.officialProduct,null,question);
  }
  assert.equal(f.readCalls.length,0);
  const next=card('new-b',nativeB);f.cards.get(nativeB).officialProductEvidence=evidence(nativeB);
  const result=await f.prepare({question:next.body+'\n腰围多少',history,currentMessages:[next,text('size','腰围多少')]});assert.equal(result.officialProduct.nativeProductId,nativeB);assert.deepEqual(f.readCalls,[{cid:'conversation-a',mid:'new-b'}]);
});

test('unknown URLs are never promoted to official evidence merely because a native card exists in history',async t=>{
  const f=fixture(t,{withReadProduct:true});f.cards.get(nativeA).officialProductEvidence=evidence();
  const result=await f.prepare({question:'https://store.weixin.qq.com/shop/a/not-verified',history:[card('old-a')]});
  assert.equal(result.productMatch.status,'unreadable-link');assert.equal(result.officialProduct,null);assert.deepEqual(f.productCalls,[]);assert.deepEqual(f.readCalls,[]);
});

test('a non-sale current card retains its local history knowledge but carries explicit fresh availability',async t=>{
  const f=fixture(t),value=f.cards.get(nativeA);value.status=11;value.officialProduct={accountId:'wx-a',nativeProductId:nativeA,status:5};value.officialProductEvidence=evidence();
  f.db.prepare('INSERT INTO knowledge(id,product_id,title,body,kind,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)').run('history-care','p-a','已购外套洗涤','请按洗涤标签轻柔手洗。','洗护','approved',stamp,stamp);
  const result=await f.supplement([],card('off-sale'));
  assert.equal(result.productMatch.productId,'p-a');assert.equal(result.productMatch.status,'matched');
  assert.deepEqual(result.productMatch.availability,{accountId:'wx-a',nativeProductId:nativeA,status:11,onSale:false,verified:true,statusText:'当前非在售'});
  assert.equal(result.buyerLinkEvidence[0].productStatus,11);assert.equal(result.buyerLinkEvidence[0].onSale,false);assert.equal(result.buyerUnderstanding.links[0].availability.status,11);
  assert.equal(result.officialProduct,null);assert.deepEqual(result.officialProductEvidence,[]);assert.equal(result.action,undefined);
  assert.equal(applicableKnowledge(f.db,{accountId:'wx-a',productId:result.productMatch.productId})[0].id,'history-care');
  assert.equal(f.db.prepare('SELECT status FROM products WHERE id=?').get('p-a').status,'active');assert.equal(f.db.prepare('SELECT status FROM knowledge WHERE id=?').get('history-care').status,'approved');
});

test('historical off-sale cards do not revive online facts or a different older on-sale product',async t=>{
  const f=fixture(t),value=f.cards.get(nativeB);value.status=11;value.officialProductEvidence=evidence(nativeB);
  const history=[card('older-a'),{id:'answered-a',role:'assistant',body:'旧款已答',meta:JSON.stringify({action:'answer'})},card('current-b',nativeB),{id:'answered-b',role:'assistant',body:'新款已答',meta:JSON.stringify({action:'answer'})}];
  const result=await f.prepare({question:'那面料呢？',history});
  assert.equal(result.question,'那面料呢？');assert.equal(result.productMatch.productId,'p-b');assert.equal(result.productMatch.availability.status,11);assert.equal(result.productMatch.availability.onSale,false);
  assert.equal(result.officialProduct,null);assert.deepEqual(result.officialProductEvidence,[]);assert.deepEqual(f.readCalls,[{cid:'conversation-a',mid:'current-b'}]);
});

test('off-sale products without a local match still expose their known native identity and status',async t=>{
  const f=fixture(t),value=f.cards.get(nativeA);value.status=11;value.sku='04325';value.title='04325 棉服';
  const result=await f.supplement();assert.equal(result.productMatch.status,'unmatched');assert.equal(result.productMatch.productId,undefined);assert.equal(result.productMatch.availability.nativeProductId,nativeA);assert.equal(result.productMatch.availability.onSale,false);
  assert.equal(result.officialProduct,null);assert.deepEqual(result.officialProductEvidence,[]);
});

test('verified off-sale links remain identifiable and are not mistaken for unreadable buyer URLs',async t=>{
  const f=fixture(t,{withReadProduct:true}),value=f.cards.get(nativeA);value.status=11;value.sku='04325';value.title='04325 棉服';
  const before=f.db.prepare('SELECT product_id FROM wechat_verified_product_links WHERE account_id=? AND url=?').get('wx-a',value.url);
  const result=await f.prepare({question:'这个面料是什么 '+value.url,currentMessages:[text('link',value.url)]});
  assert.equal(result.productMatch.status,'unmatched');assert.equal(result.productMatch.availability.status,11);assert.equal(result.buyerLinkEvidence[0].productStatus,11);assert.equal(result.buyerLinkEvidence[0].onSale,false);
  assert.equal(result.officialProduct,null);assert.deepEqual(result.officialProductEvidence,[]);
  assert.deepEqual(f.db.prepare('SELECT product_id FROM wechat_verified_product_links WHERE account_id=? AND url=?').get('wx-a',value.url),before);
});

test('returning a previously off-sale card or link to status 5 restores fresh online evidence',async t=>{
  const f=fixture(t,{withReadProduct:true}),value=f.cards.get(nativeA);value.officialProductEvidence=evidence();value.status=11;
  const first=await f.supplement();assert.equal(first.productMatch.availability.onSale,false);assert.equal(first.officialProduct,null);
  value.status=5;
  const restored=await f.supplement();assert.equal(restored.productMatch.availability.onSale,true);assert.equal(restored.officialProduct.status,5);assert.deepEqual(restored.officialProductEvidence,[evidence()]);
  const link=await f.prepare({question:value.url});assert.equal(link.productMatch.availability.status,5);assert.equal(link.officialProduct.nativeProductId,nativeA);assert.deepEqual(link.officialProductEvidence,[evidence()]);
});

test('invalid native status cannot be replaced by a matching local active product',async t=>{
  for(const status of [undefined,null,'5',NaN,-1]){
    const f=fixture(t);f.cards.get(nativeA).status=status;
    await assert.rejects(f.supplement(),error=>error.status===409&&/状态/.test(error.message));
  }
});

const stylingClarify=()=>({id:'styling',role:'assistant',body:'想搭配裤装还是裙装，偏休闲还是通勤？',meta:JSON.stringify({action:'clarify',clarification:{kind:'styling',question:'搭配什么好看，有推荐吗？'}})});

test('short styling preferences continue the pending outfit question and reverify the same native card',async t=>{
  const f=fixture(t),history=[card('main-card'),stylingClarify()];f.cards.get(nativeA).officialProductEvidence=evidence();
  for(const question of ['裤装','裙装','休闲','通勤','休闲一点的裤装','裤装\n通勤']){
    const result=await f.prepare({question,history,currentMessages:[text('preference',question)]});
    assert.match(result.question,/搭配什么好看/);assert.ok(result.question.endsWith(question));assert.equal(result.productMatch.productId,'p-a');assert.equal(result.officialProduct.nativeProductId,nativeA);
  }
  assert.equal(f.readCalls.length,6);
});

test('a standalone styling word does not globally revive a previous product or a completed outfit question',async t=>{
  const f=fixture(t);
  for(const history of [[card('main-card')],[card('main-card'),{...stylingClarify(),meta:JSON.stringify({action:'answer'})}],[card('main-card'),clarify()]]){
    const result=await f.prepare({question:'通勤',history});assert.equal(result.question,'通勤');assert.equal(result.officialProduct,null);
  }
  assert.equal(f.readCalls.length,0);
});

test('human, system and new product boundaries stop a styling preference from reusing an older card',async t=>{
  const f=fixture(t);
  for(const boundary of [{id:'human',role:'human',body:'人工接管',meta:'{}'},{id:'system',role:'system',body:'切换接待',meta:'{}'},text('new-sku','款号49889'),text('switch','换个款'),card('new-card',nativeB),text('new-link','https://store.weixin.qq.com/shop/a/unknown')]){
    const result=await f.prepare({question:'裤装',history:[card('old-card'),stylingClarify(),boundary]});
    assert.equal(result.question,'裤装');assert.equal(result.officialProduct,null,boundary.id);
  }
  assert.equal(f.readCalls.length,0);
});

test('pending styling replies also retain an authenticated native link and keep store isolation',async t=>{
  const f=fixture(t,{withReadProduct:true}),value=f.cards.get(nativeA);value.officialProductEvidence=evidence();
  const result=await f.prepare({question:'裙装',history:[text('main-link',value.url),stylingClarify()]});assert.match(result.question,/搭配什么好看/);assert.equal(result.officialProduct.nativeProductId,nativeA);assert.equal(f.productCalls.length,1);
  const wrong=await f.prepare({question:'裙装',accountId:'wx-b',history:[text('main-link',value.url),stylingClarify()]});assert.equal(wrong.officialProduct,null);assert.equal(wrong.question,'裙装');assert.equal(f.productCalls.length,1);
});

test('a new substantive question after styling clarification keeps its own intent',async t=>{
  const f=fixture(t),question='这款腰围多少？';
  const result=await f.prepare({question,history:[card('main-card'),stylingClarify()]});assert.equal(result.question,question);assert.equal(result.productMatch.productId,'p-a');assert.equal(result.question.includes('搭配什么'),false);
});

test('product questions keep an unmapped native card across the assistants own requests for a link',async t=>{
  const f=fixture(t),value=f.cards.get(nativeA);
  value.title='49257秋冬加厚配腰带宽松休闲弯刀牛仔阔腿裤女';value.sku='';value.officialProductEvidence=evidence();
  const history=[card('shared-jeans'),{id:'first',role:'assistant',body:'请问您平时穿多大码？',meta:JSON.stringify({action:'clarify'})},text('fit','这款版型正吗'),clarify('这款版型正吗')];
  for(const question of ['这款版型正吗','112斤，个高157.多大合适','112斤，个高157.多大合适\n弯刀牛仔裤','秋冬加厚？你们是加绒还是厚度？','直播多少价格？']){
    const result=await f.prepare({question,history,currentMessages:[text('current',question)]});
    assert.equal(result.productMatch.status,'unmatched',question);assert.equal(result.officialProduct.nativeProductId,nativeA,question);assert.equal(result.question,question);
    assert.deepEqual(result.officialProductEvidence,[evidence()]);assert.equal(f.readCalls.at(-1).mid,'shared-jeans');
  }
});

test('a matching short garment name restores the unanswered sizing request without changing its weight or native item',async t=>{
  const f=fixture(t),value=f.cards.get(nativeA);value.title='49257秋冬加厚弯刀牛仔阔腿裤女';value.sku='';value.officialProductEvidence=evidence();
  const history=[card('shared-jeans'),text('size','112斤，个高157.多大合适'),clarify('112斤，个高157.多大合适')];
  for(const question of ['弯刀牛仔裤','就是这款弯刀牛仔裤']){
    const result=await f.prepare({question,history,currentMessages:[text('name',question)]});
    assert.equal(result.officialProduct.nativeProductId,nativeA);assert.match(result.question,/112斤，个高157/);assert.ok(result.question.endsWith(question));assert.equal(result.productMatch.productId,undefined);
  }
});

test('a different garment description never borrows the previous card or its unanswered measurements',async t=>{
  const f=fixture(t),value=f.cards.get(nativeA);value.title='49257蓝色弯刀牛仔阔腿裤女';value.sku='';value.officialProductEvidence=evidence();
  const history=[card('shared-jeans'),text('size','112斤穿多大？'),clarify('112斤穿多大？')];
  for(const question of ['红色弯刀牛仔裤','直筒牛仔裤','羊毛衫']){
    const result=await f.prepare({question,history,currentMessages:[text('different',question)]});
    assert.equal(result.officialProduct,null,question);assert.deepEqual(result.officialProductEvidence,[],question);assert.notEqual(result.productMatch?.status,'matched',question);assert.equal(result.question,question);
  }
});

test('a new garment name remains a boundary on later attribute questions after the AI asks for its link',async t=>{
  const f=fixture(t),value=f.cards.get(nativeA);value.title='49257弯刀牛仔裤';value.sku='';value.officialProductEvidence=evidence();
  const histories=[
    [card('old-jeans'),text('new-name','羊毛大衣'),clarify('羊毛大衣')],
    [card('old-jeans'),clarify('羊毛大衣')],
    [card('old-jeans'),text('new-name','羊毛大衣'),{id:'soft',role:'assistant',body:'请人工核实',meta:JSON.stringify({action:'handoff',handoffCategory:'manual',handoffBlocking:false})}],
  ];
  for(const history of histories){
    const result=await f.prepare({question:'这款版型正吗',history});assert.equal(result.officialProduct,null);assert.deepEqual(result.officialProductEvidence,[]);assert.notEqual(result.productMatch?.status,'matched');
  }
  const same=await f.prepare({question:'这款版型正吗',history:[card('old-jeans'),text('same-name','弯刀牛仔裤'),clarify('弯刀牛仔裤')]});assert.equal(same.officialProduct.nativeProductId,nativeA);
  f.cards.get(nativeB).title='羊毛大衣';f.cards.get(nativeB).officialProductEvidence=evidence(nativeB);
  const newer=await f.prepare({question:'这款版型正吗',history:[card('old-jeans'),text('new-name','羊毛大衣'),clarify('羊毛大衣'),card('new-coat',nativeB)]});assert.equal(newer.officialProduct.nativeProductId,nativeB);
});

test('already-sent-link reminders recover a pending product question and only nonblocking manual waits retain card identity',async t=>{
  const f=fixture(t);f.cards.get(nativeA).officialProductEvidence=evidence();
  const history=[card('shared-card'),text('price','直播多少价格？'),text('reminder','不是发了吗'),{id:'soft',role:'assistant',body:'请稍等，需要人工核实',meta:JSON.stringify({action:'handoff',handoffCategory:'manual',handoffBlocking:false})}];
  const reminder=await f.prepare({question:'不是发了吗',history,currentMessages:[text('again','不是发了吗')]});
  assert.equal(reminder.officialProduct.nativeProductId,nativeA);assert.match(reminder.question,/直播多少价格/);
  const thickness=await f.prepare({question:'秋冬加厚？你们是加绒还是厚度？',history});assert.equal(thickness.officialProduct.nativeProductId,nativeA);assert.equal(thickness.question,'秋冬加厚？你们是加绒还是厚度？');
  for(const extra of [{handoffBlocking:true},{handoffCategory:'invoice'},{handoffCategory:'after-sales'},{trainingRuleId:'owner-rule'}]){
    const last={...history.at(-1),meta:JSON.stringify({...JSON.parse(history.at(-1).meta),...extra})};
    const result=await f.prepare({question:'厚度多少？',history:[...history.slice(0,-1),last]});assert.equal(result.officialProduct,null,JSON.stringify(extra));
  }
});

test('a verified unmapped card survives the real garment-length soft wait and a later product clarification',async t=>{
  const f=fixture(t),native='10001669089353';
  f.cards.set(native,{type:'product',id:native,accountId:'wx-a',title:'04391夹棉短外套',sku:'04391',status:5,officialProductEvidence:evidence(native)});
  const shared=card('shared-length-card',native),wait={id:'length-wait',role:'assistant',body:'请您稍等，这个问题需要人工客服进一步核实和处理。',meta:JSON.stringify({mode:'model',action:'handoff',handoffCategory:'manual',handoffBlocking:false,reason:'当前问题缺少足够的已审核资料，先提示等候，再由人工接管。',productMatch:{status:'unmatched',nativeProductId:native,officialVerified:true,availability:{accountId:'wx-a',nativeProductId:native,status:5,onSale:true,verified:true}}})};
  const history=[text('length','衣长'),clarify('衣长'),shared,wait];
  const result=await f.prepare({question:'衣长多少',history,currentMessages:[text('length-followup','衣长多少')]});
  assert.equal(result.question,'衣长多少');assert.equal(result.productMatch.status,'unmatched');assert.equal(result.officialProduct.nativeProductId,native);assert.deepEqual(result.officialProductEvidence,[evidence(native)]);
  const repeated=await f.prepare({question:'衣长到底多少',history:[...history,text('length-followup','衣长多少'),{...clarify('衣长多少'),id:'second-clarification'}]});
  assert.equal(repeated.officialProduct.nativeProductId,native);assert.deepEqual(f.readCalls,[{cid:'conversation-a',mid:shared.id},{cid:'conversation-a',mid:shared.id}]);
  for(const extra of [{handoffBlocking:true},{handoffCategory:'invoice'},{handoffCategory:'after-sales'},{trainingRuleId:'owner-handoff'}]){
    const blocked={...wait,meta:JSON.stringify({...JSON.parse(wait.meta),...extra})};
    const stopped=await f.prepare({question:'衣长多少',history:[...history.slice(0,-1),blocked]});assert.equal(stopped.officialProduct,null,JSON.stringify(extra));
  }
  assert.equal(f.readCalls.length,2);
});

test('an ordinary approved training answer does not erase the same product card identity',async t=>{
  const f=fixture(t);f.cards.get(nativeA).officialProductEvidence=evidence();
  const answer={id:'trained-answer',role:'assistant',body:'您好，这款可以参考已核实的商品资料。',meta:JSON.stringify({mode:'training-qa',action:'answer',answerScope:'knowledge',trainingRuleId:'owner-approved-qa'})};
  for(const tail of [[],[text('length-before-clarify','衣长多少'),clarify('衣长多少')]]){
    const result=await f.prepare({question:'衣长多少',history:[card('training-card'),answer,...tail]});assert.equal(result.officialProduct?.nativeProductId,nativeA);assert.deepEqual(result.officialProductEvidence,[evidence()]);
  }
  assert.equal(f.readCalls.length,2);
  for(const extra of [{action:'handoff',handoffCategory:'manual',handoffBlocking:false},{action:'answer',handoffBlocking:true},{mode:'training-rule',action:'handoff'}]){
    const blocked={...answer,meta:JSON.stringify({...JSON.parse(answer.meta),...extra})};
    const result=await f.prepare({question:'衣长多少',history:[card('training-card'),blocked]});assert.equal(result.officialProduct,null,JSON.stringify(extra));
  }
  assert.equal(f.readCalls.length,2);
});
