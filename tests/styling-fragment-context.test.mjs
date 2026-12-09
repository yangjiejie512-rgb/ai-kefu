import test from 'node:test';
import assert from 'node:assert/strict';
import {stylingIntent,isStylingReminder} from '../shared/styling-intent.mjs';
import {createBuyerInput} from '../server/buyer-input.mjs';
import {openStore,now} from '../server/store.mjs';

const aid='styling-fragments-shop',pid='10001669089353',original='帮我搭配一下可以吗';
const buyer=(body,id='buyer')=>({id,role:'buyer',body,meta:'{}'});
const card=(id='anchor',nativeId=pid)=>({id,role:'buyer',body:'[商品卡片] '+nativeId,meta:JSON.stringify({remote:true,msgType:'product_share',productCard:{id:nativeId}})});
const prompt=(question=original,{body='您想搭配哪一类衣服？',...extra}={})=>({id:'prompt',role:'assistant',body,meta:JSON.stringify({action:'clarify',clarification:{kind:'styling',question},...extra})});
const askCard=question=>prompt(question,{body:'把想搭配的这件衣服的商品卡片或链接发我一下，我再结合您喜欢的风格帮您选。'});
const legacy=()=>[buyer(original),askCard(original),card(),prompt(),buyer('休闲风'),prompt(original+'\n休闲风'),buyer('裤子'),askCard('裤子')];
const context=(extra={})=>({accountId:aid,anchorId:pid,key:'pants',category:'裤子',style:'casual',originalQuestion:original,question:original+'\n休闲风\n裤子',verifiedAt:now(),...extra});
const scoped=value=>prompt(value.question,{clarification:{kind:'styling',question:value.question,stylingContext:value}});
function fixture(t){
  const db=openStore(':memory:',false),stamp=now(),reads=[];t.after(()=>db.close());
  db.prepare('INSERT INTO channel_accounts VALUES(?,?,?,?,?,?,?)').run(aid,'wechat','搭配片段店','','',stamp,stamp);
  const service=createBuyerInput({db,vision:{describe:()=>assert.fail('No image read')},readCard:async(cid,mid)=>{reads.push({cid,mid});return {id:pid,type:'product',accountId:aid,title:'休闲连帽外套',status:5};},readProduct:async(accountId,nativeId)=>{reads.push({accountId,nativeId});return {id:nativeId,type:'product',accountId,title:'休闲连帽外套',status:5};}});
  return {reads,prepare:(question,history,extra={})=>service.prepare({question,history,currentMessages:[buyer(question,'current')],conversationId:'conversation',accountId:aid,...extra})};
}

test('fragmented casual and pants selections retain the requested first anchor rather than treating pants as its name',async t=>{
  const f=fixture(t),history=legacy().slice(0,-2),question='裤子',intent=stylingIntent(question,history),result=await f.prepare(question,history);
  assert.equal(intent.style,'casual');assert.equal(intent.key,'pants');assert.match(result.question,/搭配/);assert.match(result.question,/休闲风/);assert.ok(result.question.endsWith(question));
  assert.equal(result.officialProduct.nativeProductId,pid);assert.deepEqual(f.reads,[{cid:'conversation',mid:'anchor'}]);
});

test('legacy ask-card reminders and direct task restatements retain both earlier buyer preferences',async t=>{
  for(const question of ['不是给你发了吗','你帮我搭配一下啊']){
    const f=fixture(t),intent=stylingIntent(question,legacy()),result=await f.prepare(question,legacy());
    assert.equal(intent.style,'casual');assert.equal(intent.key,'pants');assert.match(result.question,/休闲风/);assert.match(result.question,/裤子/);assert.equal(result.officialProduct.nativeProductId,pid);
  }
  assert.equal(isStylingReminder('不是给你发了吗'),true);assert.equal(isStylingReminder('我发货后要退款'),false);
});

test('preferences before the requested first card remain in scope but another unsolicited card starts a new scope',()=>{
  const history=[buyer('帮我搭配裤子，休闲风'),askCard('帮我搭配裤子，休闲风'),card(),prompt('帮我搭配一下')];
  const result=stylingIntent('弹链接',history);assert.equal(result.key,'pants');assert.equal(result.style,'casual');
  assert.equal(stylingIntent('休闲风',[...history,card('new','20002')]),null);
});

test('a scoped pending context supports a fresh account-bound anchor read when the old card is outside the window',async t=>{
  const f=fixture(t),history=[scoped(context())],intent=stylingIntent('你帮我搭配一下啊',history),result=await f.prepare('你帮我搭配一下啊',history);
  assert.equal(intent.anchorId,pid);assert.equal(intent.anchorAccountId,aid);assert.equal(intent.style,'casual');assert.equal(intent.key,'pants');
  assert.deepEqual(f.reads,[{accountId:aid,nativeId:pid}]);assert.equal(result.officialProduct.nativeProductId,pid);
});

test('foreign or incomplete pending metadata cannot authorize an anchor read in this account',async t=>{
  const f=fixture(t),foreign=[scoped(context({accountId:'other-shop'}))];
  const result=await f.prepare('裤子',foreign);assert.equal(result.officialProduct,null);assert.deepEqual(f.reads,[]);
  for(const changed of [{verifiedAt:undefined},{verifiedAt:'invalid'},{accountId:''},{anchorId:17},{style:'made-up'},{key:'pants',category:'上衣'}]){
    const intent=stylingIntent('裤子',[scoped(context(changed))]);assert.equal(intent?.anchorId,undefined);
  }
});

test('an explicit current reference overrides the pending anchor identity',()=>{
  const history=[scoped(context())];
  for(const question of ['帮我搭配裤子，款号99999','给这款搭配裤子 https://store.weixin.qq.com/shop/a/new-item','这款搭配裤子，商品ID：20002']){
    const intent=stylingIntent(question,history);assert.equal(intent.anchorId,undefined,question);assert.equal(intent.key,'pants');
  }
});

test('real human, system and mandatory-operation boundaries stop a pending scoped context',async t=>{
  const f=fixture(t),base=[scoped(context())];
  for(const role of ['human','system']){
    const history=[...base,{role,body:'接管处理',meta:'{}'}],result=await f.prepare('裤子',history);assert.equal(stylingIntent('裤子',history),null);assert.equal(result.officialProduct,null);
  }
  assert.equal(stylingIntent('我要退款，帮我搭配裤子',base),null);assert.deepEqual(f.reads,[]);
});
