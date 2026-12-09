import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {AppError} from '../server/assistant.mjs';
import {createBuyerInput} from '../server/buyer-input.mjs';
import {immediateHandoffCategory} from '../shared/reception-policy.mjs';

const stamp='2026-11-26T07:00:00.000Z';
const nativeA='10001797963132',nativeB='10001797963139';
const image=id=>({id,role:'buyer',body:'[买家发送了图片]',meta:JSON.stringify({remote:true,msgType:'image'})});
const text=(id,body)=>({id,role:'buyer',body,meta:'{}'});
const card=(id,pid=nativeA)=>({id,role:'buyer',body:'[商品卡片] '+pid,meta:JSON.stringify({remote:true,msgType:'product_share',productCard:{id:pid}})});
const answer=id=>({id,role:'assistant',body:'已回答。',meta:JSON.stringify({action:'answer'})});

function fixture(t,{onVision,onCard}={}){
  const db=openStore(':memory:',false);t.after(()=>db.close());
  for(const [id,title,sku] of [['p-a','49763 假两件棉服','49763'],['p-b','49889 连帽外套','49889']])db.prepare('INSERT INTO products(id,title,sku,created_at,updated_at) VALUES (?,?,?,?,?)').run(id,title,sku,stamp,stamp);
  for(const id of ['wx-a','wx-b'])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(id,'wechat',id,'','',stamp,stamp);
  const visualCalls=[],cardCalls=[],descriptions=new Map();
  const verified={type:'product',id:nativeA,accountId:'wx-a',title:'49763 假两件棉服',sku:'49763',status:5,url:'https://store.weixin.qq.com/shop/a/already-verified'};
  const service=createBuyerInput({db,vision:{describe:async(cid,mid)=>{
    visualCalls.push({cid,mid});if(onVision)return onVision(cid,mid);
    return {messageId:mid,summary:'一张商品截图。',text:'',buyerRequest:'',productRefs:[],warnings:[],model:'synthetic-vision',...descriptions.get(mid)};
  }},readCard:async(cid,mid)=>{cardCalls.push({cid,mid});return onCard?onCard(cid,mid):verified;}});
  const prepare=options=>service.prepare({question:'这张图是什么？',history:[],currentMessages:[],conversationId:'conversation-a',accountId:'wx-a',...options});
  return {db,prepare,visualCalls,cardCalls,descriptions,verified};
}

test('ordinary text and unknown links do not invoke image or product APIs, and unknown links block old product fallback',async t=>{
  const f=fixture(t),ordinary=await f.prepare({question:'款号49763的材质是什么？'});
  assert.equal(ordinary.productMatch.productId,'p-a');assert.deepEqual(ordinary.buyerMediaEvidence,[]);assert.deepEqual(ordinary.buyerLinkEvidence,[]);
  const unresolved=await f.prepare({question:'这件呢 https://v.douyin.com/opaque/'});
  assert.equal(unresolved.productMatch.status,'unreadable-link');assert.equal(unresolved.buyerLinkEvidence[0].status,'unresolved');
  assert.deepEqual(f.visualCalls,[]);assert.deepEqual(f.cardCalls,[]);
});

test('batched images retain their own descriptions and buyer requests without promoting arbitrary screenshot text to policy instructions',async t=>{
  const f=fixture(t);f.descriptions.set('i-a',{summary:'标签款号49763。',text:'商品名称棉服。页面有退款和开票按钮。',productRefs:['款号：49763']});
  f.descriptions.set('i-b',{summary:'买家的询问截图。',buyerRequest:'我140多斤穿几个加？',productRefs:['款号：49763']});
  const result=await f.prepare({question:'看看这些',currentMessages:[image('i-a'),image('i-b')]});
  assert.equal(result.productMatch.productId,'p-a');assert.equal(result.buyerMediaEvidence.length,2);assert.match(result.question,/我140多斤穿几个加/);
  assert.equal(immediateHandoffCategory(result.question),null);assert.equal(result.question.includes('退款和开票按钮'),false);
  assert.deepEqual(f.visualCalls,[{cid:'conversation-a',mid:'i-a'},{cid:'conversation-a',mid:'i-b'}]);
  assert.equal(result.buyerUnderstanding.images.length,2);assert.equal(JSON.stringify(result.buyerUnderstanding).includes('data:image/'),false);
});

test('explicit requests in current screenshots preserve hard reception rules even alongside rude text',async t=>{
  for(const [request,category]of [['我要开发票','invoice'],['我刚下单，帮我把M码改成L码','after-sales'],['找人工客服','manual']]){
    const f=fixture(t);f.descriptions.set('operation',{buyerRequest:request,text:request});
    const result=await f.prepare({question:'[买家发送了图片]\n你个傻逼',currentMessages:[image('operation'),text('rude','你个傻逼')]});
    assert.equal(immediateHandoffCategory(result.question),category);assert.match(result.question,new RegExp(request));
  }
});

test('a follow-up can reuse an earlier image, while an explicit new product question ignores it',async t=>{
  const f=fixture(t);f.descriptions.set('earlier',{productRefs:['款号：49763']});
  const history=[image('earlier'),answer('done')];
  const reuse=await f.prepare({question:'那这件穿多大？',history});assert.equal(reuse.productMatch.productId,'p-a');assert.equal(f.visualCalls.length,1);
  const switched=await f.prepare({question:'款号49889穿多大？',history});assert.equal(switched.productMatch.productId,'p-b');assert.equal(switched.buyerMediaEvidence.length,0);assert.equal(f.visualCalls.length,1);
});

test('short problem follow-ups retain the recent buyer picture without requiring a picture pronoun',async t=>{
  const f=fixture(t);f.descriptions.set('problem',{summary:'衣服洗标截图。',text:'建议轻柔手洗。'});
  const history=[image('problem'),text('details','衣服洗标上的字看不太清楚'),answer('clarified')];
  for(const question of ['怎么办？','怎么处理？','是怎么回事啊？','帮我看看','还是不行','请问应该怎么解决呢？']){
    const before=f.visualCalls.length,result=await f.prepare({question,history});
    assert.equal(result.question,question);assert.equal(result.buyerMediaEvidence.length,1,question);
    assert.equal(result.buyerMediaEvidence[0].messageId,'problem');assert.match(result.buyerMediaEvidence[0].text,/轻柔手洗/);
    assert.equal(f.visualCalls.length,before+1);
  }
});

test('implicit picture follow-ups stop after a different question, media type or a required handoff',async t=>{
  const f=fixture(t),initial=[image('problem'),answer('observed')];
  const boundaries=[
    [text('shipping','我的订单什么时候发货？'),answer('shipping-answer')],
    [text('same-product-new-question','这款多少钱？'),answer('price-answer')],
    [text('off-topic','明天天气怎么样？'),answer('off-topic-answer')],
    [{id:'required-handoff',role:'assistant',body:'请稍等人工处理。',meta:JSON.stringify({action:'handoff',handoffCategory:'after-sales',handoffBlocking:true})}],
    [{id:'no-order-topic',role:'assistant',body:'了解，您还没有下单。',meta:JSON.stringify({action:'answer',ordinaryConversation:{kind:'no-order',resetsOrderContext:true}})}],
    [{id:'ended-topic',role:'assistant',body:'您喜欢什么款式呢？',meta:JSON.stringify({action:'clarify',endsPreviousTopic:true})}],
    [{id:'nested-ended-topic',role:'assistant',body:'您喜欢什么款式呢？',meta:JSON.stringify({action:'clarify',ordinaryConversation:{endsPreviousTopic:true}})}],
    [{id:'new-file',role:'buyer',body:'[买家发送了文件]',meta:JSON.stringify({msgType:'file'})},answer('file-answer')],
    [{id:'human',role:'human',body:'人工已处理',meta:'{}'}],
    [{id:'system',role:'system',body:'已交回AI',meta:'{}'}],
  ];
  for(const boundary of boundaries){
    const result=await f.prepare({question:'怎么办？',history:[...initial,...boundary]});
    assert.equal(result.buyerMediaEvidence.length,0,boundary[0].id);
  }
  assert.equal(f.visualCalls.length,0);
});

test('short picture continuations preserve scope, history limits and explicit current product changes',async t=>{
  const f=fixture(t),history=[image('problem'),answer('observed')];
  for(const question of ['你好','你是谁？','款号49889，这个怎么办？','帮我推荐另一款外套','这个链接怎么办 https://store.weixin.qq.com/shop/a/unknown']){
    const result=await f.prepare({question,history});assert.equal(result.buyerMediaEvidence.length,0,question);
  }
  const withoutPicture=await f.prepare({question:'怎么处理？',history:[answer('not-an-image')]});assert.equal(withoutPicture.buyerMediaEvidence.length,0);
  const tooOld=await f.prepare({question:'怎么办？',history:[image('old'),...Array.from({length:18},(_,index)=>answer('answered-'+index))]});assert.equal(tooOld.buyerMediaEvidence.length,0);
  assert.equal(f.visualCalls.length,0);
  const continued=await f.prepare({question:'怎么办？',history:[image('problem'),answer('observed'),text('still','还是不行'),answer('followed-up')]});
  assert.equal(continued.buyerMediaEvidence.length,1);assert.equal(f.visualCalls.length,1);
});

test('older images never override later product cards, explicit text changes, links or completed human handoffs',async t=>{
  const f=fixture(t);f.descriptions.set('old-a',{productRefs:['款号：49763']});
  Object.assign(f.verified,{id:nativeB,title:'49889 连帽外套',sku:'49889'});
  const switches=[card('new-b',nativeB),text('sku-b','款号49889'),text('unreadable-new-product','https://store.weixin.qq.com/shop/a/new-product'),{id:'system',role:'system',body:'人工已接管',meta:'{}'},{id:'human',role:'human',body:'已处理',meta:'{}'}];
  for(const latest of switches){
    const result=await f.prepare({question:'那这件穿多大？',history:[image('old-a'),answer('old-answer'),latest,answer('new-answer')]});
    assert.equal(result.buyerMediaEvidence.length,0,latest.body);
    if(latest.id==='new-b')assert.equal(result.productMatch.productId,'p-b',latest.body);
    else assert.equal(result.productMatch,null,latest.body);
  }
  assert.equal(f.visualCalls.length,0);
});

test('a repeated history/current image is interpreted once and a failed required image cannot silently produce an answer',async t=>{
  const f=fixture(t),same=image('same');
  const result=await f.prepare({question:'看看这张',history:[same],currentMessages:[same]});assert.equal(result.buyerMediaEvidence.length,1);assert.equal(f.visualCalls.length,1);
  const broken=fixture(t,{onVision:async()=>{throw new AppError('图片下载失败，请人工查看。',502);}});
  await assert.rejects(broken.prepare({currentMessages:[image('broken')]}),error=>error.status===502&&/人工查看/.test(error.message));
  assert.equal(broken.cardCalls.length,0);
  await assert.rejects(f.prepare({conversationId:null,currentMessages:[image('orphan')]}),error=>error.status===409&&/会话/.test(error.message));
});

test('too many current images or cards are stopped before any network-dependent interpretation',async t=>{
  const f=fixture(t);
  for(const messages of [Array.from({length:5},(_,i)=>image('image-'+i)),Array.from({length:5},(_,i)=>card('card-'+i))])await assert.rejects(f.prepare({currentMessages:messages}),error=>error.status===409&&/较多/.test(error.message));
  assert.deepEqual(f.visualCalls,[]);assert.deepEqual(f.cardCalls,[]);
});

test('conflicting visual, card, typed product and unresolved link references stay ambiguous',async t=>{
  const f=fixture(t);f.descriptions.set('a',{productRefs:['款号：49763']});f.descriptions.set('b',{productRefs:['款号：49889']});
  assert.equal((await f.prepare({currentMessages:[image('a'),image('b')]})).productMatch.status,'ambiguous');
  assert.equal((await f.prepare({question:'款号49889，这个呢？',currentMessages:[image('a')]})).productMatch.status,'ambiguous');
  assert.equal((await f.prepare({currentMessages:[image('b'),card('card-a')]})).productMatch.status,'ambiguous');
  assert.equal((await f.prepare({question:'这个链接呢 https://store.weixin.qq.com/shop/a/unknown',currentMessages:[image('a')]})).productMatch.status,'ambiguous');
});

test('native card placeholders do not become typed SKUs and verified links retain current-shop identity',async t=>{
  const f=fixture(t);f.db.prepare('INSERT INTO wechat_products VALUES (?,?,?,?,?,?,?)').run('wx-a',nativeA,'49763 假两件棉服','49763','',5,stamp);
  const current=card('native-card'),result=await f.prepare({question:current.body+'\n这款面料如何？',currentMessages:[current,text('follow-up','这款面料如何？')]});
  assert.equal(result.productMatch.productId,'p-a');assert.equal(result.buyerLinkEvidence[0].source,'official-product-card');assert.equal(result.buyerLinkEvidence[0].status,'matched');
  assert.deepEqual(f.cardCalls,[{cid:'conversation-a',mid:'native-card'}]);
  assert.equal((await f.prepare({question:f.verified.url})).productMatch.productId,'p-a');
  assert.equal((await f.prepare({question:f.verified.url,accountId:'wx-b'})).productMatch.status,'unreadable-link');
});

test('missing and cross-store native cards cannot fall back to another product',async t=>{
  const missing=fixture(t),noId=card('missing');noId.meta=JSON.stringify({remote:true,msgType:'product_share'});
  assert.equal((await missing.prepare({question:noId.body,currentMessages:[noId]})).productMatch.status,'unmatched');assert.deepEqual(missing.cardCalls,[]);
  const wrongStore=fixture(t,{onCard:async()=>({type:'product',id:nativeA,accountId:'wx-b',title:'49763 假两件棉服',sku:'49763'})});
  await assert.rejects(wrongStore.prepare({question:'看这款',currentMessages:[card('other-shop-card')]}),error=>error.status===409&&/店铺/.test(error.message));
  const wrongId=fixture(t,{onCard:async()=>({type:'product',id:nativeB,accountId:'wx-a',title:'49889 连帽外套',sku:'49889'})});
  await assert.rejects(wrongId.prepare({question:'看这款',currentMessages:[card('changed-product-card',nativeA)]}),error=>error.status===409);
});
