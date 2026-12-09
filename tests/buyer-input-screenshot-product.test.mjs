import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {createBuyerInput} from '../server/buyer-input.mjs';
import {formatOfficialProductEvidence} from '../server/wechat/product-evidence.mjs';

const aid='screenshot-shop',pid='10001673307382',original='请问衣服发货时直接带围巾不';
const buyer=(id,body)=>({id,role:'buyer',body,meta:'{}'});
const picture=(id='picture')=>({id,role:'buyer',body:'[买家发送了图片]',meta:JSON.stringify({msgType:'image',remote:true})});
const clarification=(question=original)=>({id:'ask-product',role:'assistant',body:'请发商品卡片或截图。',meta:JSON.stringify({action:'clarify',clarification:{kind:'product',question}})});
function fixture(t){
  const db=openStore(':memory:',false),stamp=now(),reads=[],identifications=[],visions=[];
  t.after(()=>db.close());
  db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(aid,'wechat','截图店','','',stamp,stamp);
  db.prepare('INSERT INTO products(id,title,sku,created_at,updated_at)VALUES(?,?,?,?,?)').run('local-item','49763 外套','49763',stamp,stamp);
  db.prepare('INSERT INTO wechat_products VALUES(?,?,?,?,?,?,?)').run(aid,pid,'49763 外套','49763','',5,stamp);
  const state={matchKind:'visual-candidate',result:true,accountId:aid,status:5,included:true,description:{summary:'商品详情截图，一件外套。',text:'',buyerRequest:'',productRefs:[],warnings:[]}};
  function card(){
    const fetchedAt=now(),product={product_id:pid,title:'49763 外套',spu_code:'49763',status:state.status,attrs:[{attr_key:'包装清单',attr_value:state.included?'衣服一件，围巾一条':'衣服一件，不含围巾'}],size_chart:{enable:false},skus:[],desc_info:{desc:state.included?'包装清单：衣服一件，围巾一条':'包装清单：衣服一件，不含围巾'}};
    const evidence=formatOfficialProductEvidence({accountId:state.accountId,verifiedAccountId:state.accountId,nativeProductId:pid,product,fetchedAt});
    return {id:pid,type:'product',accountId:state.accountId,title:product.title,sku:'49763',status:state.status,checkedAt:fetchedAt,thumb:'https://img.yzcdn.cn/synthetic.png',officialProduct:evidence,officialProductEvidence:[evidence]};
  }
  const service=createBuyerInput({db,vision:{describe:async(cid,mid)=>{visions.push({cid,mid});return {messageId:mid,...state.description};}},readCard:()=>assert.fail('No native card was received'),readProduct:async(accountId,nativeId)=>{reads.push({accountId,nativeId});return card();},identifyImage:async args=>{identifications.push(args);return state.result?{card:card(),matchKind:state.matchKind,candidateCount:1,confirmationRequired:state.matchKind!=='title'}:null;}});
  const prepare=async(question,{history=[],currentMessages=[buyer('current',question)]}={})=>service.prepare({question,history,currentMessages,conversationId:'conversation',accountId:aid});
  const prompt=(candidate,extra={})=>({id:'candidate',role:'assistant',body:'是不是这款？',meta:JSON.stringify({action:'clarify',mode:'screenshot-product-match',remote:true,delivery:'sent',sentAt:now(),clarification:{kind:'image-product',question:candidate.question},imageProductCandidate:candidate,productCard:{id:pid,accountId:aid,status:5},...extra})});
  return {state,reads,identifications,visions,card,prepare,prompt};
}
async function identify(f){const image=picture();return f.prepare(image.body,{history:[buyer('question',original),clarification()],currentMessages:[image]});}

test('readable unique screenshot titles bind fresh official facts and retain the earlier question',async t=>{
  const f=fixture(t);f.state.matchKind='title';f.state.description.productTitle='49763 外套';
  const result=await identify(f);
  assert.equal(f.identifications.length,1);assert.equal(f.identifications[0].accountId,aid);assert.equal(f.identifications[0].descriptions[0].productTitle,'49763 外套');
  assert.equal(result.question,original);assert.equal(result.officialProduct.nativeProductId,pid);assert.match(result.officialProductEvidence[0].body,/围巾一条/);
  assert.equal(result.buyerLinkEvidence[0].source,'official-product-image-title');assert.equal(result.imageProductCandidate,undefined);
  assert.deepEqual(result.imageProductReference,{accountId:aid,nativeProductId:pid,title:'49763 外套'});
});

test('visual similarity exposes a confirmation candidate without promoting its facts',async t=>{
  const f=fixture(t),result=await identify(f);
  assert.equal(result.officialProduct,null);assert.deepEqual(result.officialProductEvidence,[]);assert.equal(result.productMatch,null);
  assert.equal(result.imageProductCandidate.question,original);assert.equal(result.imageProductCandidate.confirmationRequired,true);
  assert.equal(result.imageProductCandidate.nativeProductId,pid);assert.equal(result.imageProductCandidate.thumb,f.card().thumb);assert.ok(result.imageProductCandidate.checkedAt);
});

test('explicit confirmation freshly reads the same shop and restores the original question',async t=>{
  const f=fixture(t),candidate=(await identify(f)).imageProductCandidate;f.state.included=false;
  const result=await f.prepare('就是这款',{history:[picture(),f.prompt(candidate)]});
  assert.deepEqual(f.reads,[{accountId:aid,nativeId:pid}]);assert.equal(result.question,original);assert.match(result.officialProductEvidence[0].body,/不含围巾/);
  assert.equal(result.buyerLinkEvidence[0].source,'official-product-image-confirmation');assert.equal(f.visions.length,1);assert.equal(f.identifications.length,1);
});

test('an assertive confirmation can carry a new product question without reviving the old question',async t=>{
  const f=fixture(t),candidate=(await identify(f)).imageProductCandidate,history=[picture(),f.prompt(candidate)];
  const result=await f.prepare('对，就是这款，面料是什么？',{history});
  assert.equal(result.question,'面料是什么?');assert.equal(result.officialProduct.nativeProductId,pid);assert.equal(result.buyerLinkEvidence[0].source,'official-product-image-confirmation');
  assert.equal(f.reads.length,1);assert.equal(result.question.includes(original),false);
});

test('question-form confirmations, unsafe tails and a new-product tail do not bind a candidate',async t=>{
  const f=fixture(t),candidate=(await identify(f)).imageProductCandidate,history=[picture(),f.prompt(candidate)];
  for(const question of ['是这款吗','是这款？','是不是这款吗']){
    const result=await f.prepare(question,{history});assert.equal(result.officialProduct,null);assert.equal(result.imageProductCandidate.nativeProductId,pid);
  }
  for(const question of ['对，就是这款，我要退款','对，就是这款，换一款裙子面料是什么？']){
    const result=await f.prepare(question,{history});assert.equal(result.officialProduct,null);
  }
  assert.equal(f.reads.length,0);
});

test('a rejected or ambiguous acknowledgement never binds the candidate',async t=>{
  const f=fixture(t),candidate=(await identify(f)).imageProductCandidate,history=[picture(),f.prompt(candidate)];
  const no=await f.prepare('不是这款',{history});assert.equal(no.imageProductCandidateRejected,true);assert.equal(no.officialProduct,null);assert.equal(f.reads.length,0);
  const unclear=await f.prepare('啊这个',{history});assert.equal(unclear.imageProductCandidate.nativeProductId,pid);assert.equal(unclear.imageProductCandidate.question,original);assert.equal(unclear.officialProduct,null);assert.equal(f.reads.length,0);
  const greeting=await f.prepare('你好',{history});assert.equal(greeting.officialProduct,null);assert.equal(f.reads.length,0);
});

test('partial, stale, malformed and foreign confirmation prompts cannot restore a screenshot',async t=>{
  const f=fixture(t),candidate=(await identify(f)).imageProductCandidate;
  for(const extra of [{delivery:'queued',deliveredParts:1},{delivery:'failed',deliveredParts:1},{remote:false},{sentAt:undefined},{sentAt:'bad'},{sentAt:new Date(Date.now()-49*3600000).toISOString()},{productCard:{id:pid,accountId:'other',status:5}},{imageProductCandidate:{...candidate,accountId:'other'}}]){
    const result=await f.prepare('是的',{history:[picture(),f.prompt(candidate,extra)]});assert.equal(result.imageProductUnresolved,true);assert.equal(result.officialProduct,null);
  }
  assert.equal(f.reads.length,0);assert.equal(f.identifications.length,1);assert.equal(f.visions.length,1);
});

test('reminders after the screenshot retain the pending question without treating the reminder as confirmation',async t=>{
  const f=fixture(t),image=picture(),history=[buyer('question',original),clarification(),image,{...clarification(),id:'ask-clearer'}];
  for(const reminder of ['啊这个','问题不是都发给您了吗']){
    const result=await f.prepare(reminder,{history});assert.match(result.question,/请问衣服发货时直接带围巾不/);assert.equal(result.imageProductCandidate.question,result.question);assert.equal(result.officialProduct,null);
  }
});

test('unknown product images ask for clearer identity while order and explicit after-sales images avoid catalog matching',async t=>{
  const f=fixture(t);f.state.result=false;
  const unknown=await identify(f);assert.equal(unknown.imageProductUnresolved,true);assert.equal(unknown.question,original);
  const baseline=f.identifications.length;f.state.description.summary='订单截图，商品外套，显示退款和物流按钮';
  const image=picture('order'),order=await f.prepare(image.body,{currentMessages:[image]});assert.equal(order.imageProductUnresolved,undefined);assert.equal(f.identifications.length,baseline);
  f.state.description.summary='外套的破损图片';f.state.description.buyerRequest='我要退货';
  const damaged=await f.prepare(image.body,{currentMessages:[image]});assert.equal(damaged.imageProductUnresolved,undefined);assert.equal(f.identifications.length,baseline);
});

test('explicit image product IDs take precedence over the screenshot matcher',async t=>{
  const f=fixture(t);f.state.description.productRefs=['商品ID：'+pid];
  const result=await identify(f);assert.equal(result.officialProduct.nativeProductId,pid);assert.equal(f.reads.length,1);assert.equal(f.identifications.length,0);
});

test('delivered screenshot answers establish scoped product followups with fresh reads and topic boundaries',async t=>{
  const f=fixture(t);f.state.matchKind='title';const initial=await identify(f),answer={id:'answered',role:'assistant',body:'已核实围巾。',meta:JSON.stringify({action:'answer',remote:true,delivery:'sent',sentAt:now(),imageProductReference:initial.imageProductReference})};
  f.state.included=false;const next=await f.prepare('这款带围巾吗',{history:[picture(),answer]});assert.equal(next.buyerLinkEvidence[0].source,'official-product-image-history');assert.match(next.officialProductEvidence[0].body,/不含围巾/);assert.equal(f.reads.length,1);
  for(const role of ['human','system']){const result=await f.prepare('这款带围巾吗',{history:[picture(),answer,{id:'boundary',role,body:'接管',meta:'{}'}]});assert.equal(result.officialProduct,null);}
  assert.equal(f.reads.length,1);
});

test('new questions and human or system interventions cannot silently confirm an older candidate',async t=>{
  const f=fixture(t),candidate=(await identify(f)).imageProductCandidate;
  for(const boundary of [{role:'human',body:'接管',meta:'{}'},{role:'system',body:'重置',meta:'{}'},buyer('new-question','换一款裙子')]){
    const result=await f.prepare('是的',{history:[picture(),f.prompt(candidate),{id:'boundary',...boundary}]});assert.equal(result.officialProduct,null);assert.equal(result.imageProductCandidate,undefined);
  }
  assert.equal(f.reads.length,0);
});

test('the matcher cannot promote a foreign-store card or stale callback result',async t=>{
  const f=fixture(t);f.state.accountId='other';await assert.rejects(identify(f),error=>error.status===409);
});
