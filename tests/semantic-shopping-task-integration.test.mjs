import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';
import {now} from '../server/store.mjs';
import {shouldInterpretShopping} from '../server/shopping-task-routing.mjs';
import {productShoppingIntent} from '../shared/product-shopping-intent.mjs';
import{pendingHandoffs}from'../src/handoff-state.mjs';

const original='我是东北那嘎达的，那地嘎嘎冷，我的裤子摔了一跤卡秃鲁皮了，裤子都磨破了，你们家有几款好的裤子推荐一下吗?';
const semanticProbe='这天儿一出门腿都打颤，给我整两条扛冻的瞅瞅呗';
const hotSemanticProbe='天热得够呛，给我整两条跑步穿的透气搭档吧';
const buyerId='synthetic-semantic-shopping-buyer',pantsId='860001',coatId='860002',foreignId='999999';
const cold={season:'winter',warmth:'high',region:'东北',climate:'very-cold'};
const hotSport={season:'summer',style:'sport',length:'short',warmth:'none',climate:'hot'};
const photo=id=>'https://mmecimage.cn/synthetic-semantic-shopping/'+id+'.jpg';
function semanticResponse(content,streaming){
  const usage={prompt_tokens:18,completion_tokens:14,completion_tokens_details:{reasoning_tokens:0}};
  if(!streaming)return Response.json({choices:[{finish_reason:'stop',message:{content}}],usage});
  const events=[{choices:[{index:0,delta:{content},finish_reason:null}]},{choices:[{index:0,delta:{},finish_reason:'stop'}]},{choices:[],usage}];
  return new Response(events.map(event=>'data: '+JSON.stringify(event)+'\n\n').join('')+'data: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
}
function product(id,title,style){return {product_id:id,title,spu_code:style,status:5,head_imgs:[photo(id)],
  attrs:[{attr_key:'适用季节',attr_value:'冬季'},{attr_key:'厚薄',attr_value:'加厚'},{attr_key:'填充物',attr_value:'聚酯纤维'}],
  desc_info:{desc:'冬季加厚款，填充物为聚酯纤维。',imgs:[]},size_chart:{enable:false},spu_deliver_info:{is_spu_range:0},
  skus:[{sku_id:id+'1',status:5,sku_attrs:[{attr_key:'颜色分类',attr_value:'黑色'},{attr_key:'尺码',attr_value:'L'}],sku_deliver_info:{stock_type:0}}]};}

// Real app, callback routing, fresh catalog verification and multipart receipt
// handling run only against synthetic memory stores and intercepted providers.
async function fixture(t,{catalogReady=true,semanticMode='high'}={}){
  let secrets={},serial=0;const calls=[],sent=[],semanticCalls=[],genericModels=[];
  const products=new Map([product(pantsId,'09597 冬季加厚抓绒长裤','09597'),product(coatId,'49997 冬季短款加厚保暖棉服','49997')].map(value=>[value.product_id,value]));
  const state={catalogReady,semanticMode};
  const app=createApp({dbPath:':memory:',seed:false,apiKey:'synthetic-semantic-shopping-key',wechatDebounceMs:1000000,
    channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},fetchImpl:async(input,options={})=>{
      const url=new URL(input),path=url.pathname,body=typeof options.body==='string'?JSON.parse(options.body):null;calls.push({path,body});
      if(path==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-semantic-shopping-token',expires_in:7200});
      if(path==='/relay/pull')return Response.json({items:[],verifiedAt:now()});
      if(path==='/relay/ack')return Response.json({ok:true});
      if(path==='/channels/ec/product/list/get'){const ids=state.catalogReady?[...products.keys()]:[];return Response.json({errcode:0,product_ids:ids,next_key:'',total_num:ids.length});}
      if(path==='/channels/ec/product/get'){assert.equal(body.data_type,1);assert.ok(products.has(body.product_id),'Only current-shop product IDs may be read');return Response.json({errcode:0,product:structuredClone(products.get(body.product_id))});}
      if(path==='/channels/ec/order/list/get')return Response.json({errcode:0,order_id_list:[],has_more:false,next_key:''});
      if(path==='/channels/ec/commkf/sendmsg'){sent.push(body);return Response.json({errcode:0,msg_id:'synthetic-semantic-out-'+sent.length});}
      if(url.hostname==='dashscope.aliyuncs.com'){
        if(String(body.messages?.[0]?.content||'').startsWith('你是服装客服的当前任务分类器')){
          const context=JSON.parse(body.messages[1].content),serialized=JSON.stringify(context);semanticCalls.push(context);
          for(const value of [buyerId,pantsId,coatId,foreignId])assert.equal(serialized.includes(value),false,'The semantic classifier must not receive buyer or product IDs');
          if(state.semanticMode==='failed')return semanticResponse('INVALID-SEMANTIC-JSON',!!body.stream);
          const probe=context.question===semanticProbe;
          const hot=state.semanticMode==='hot-sport';
          const task={task:'shopping-recommendation',categoryKey:'pants',preferences:hot?hotSport:probe?{season:'winter',warmth:'high'}:cold,
            confidence:state.semanticMode==='low'?'low':'high',reason:probe||hot?'buy-new-garment':'replace-personal-old-garment'};
          return semanticResponse(JSON.stringify(task),!!body.stream);
        }
        genericModels.push(body);assert.fail('Semantic task recovery must not invoke a second generic answer model or hallucinate a link');
      }
      assert.fail('Unexpected synthetic semantic-shopping request '+url.hostname+path);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const base='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,method='GET',body)=>{const response=await fetch(base+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const result=await response.json();assert.ok(response.ok,JSON.stringify(result));return result;};
  const {id:aid}=await request('/accounts','POST',{name:'合成旧衣新购语义隔离店',platform:'wechat'});
  await request('/wechat/'+aid+'/setup','POST',{});await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticSemanticShoppingSecret',relayUrl:'https://semantic-callback.example.com'});
  await request('/wechat/'+aid+'/check','POST',{});await request('/wechat/'+aid+'/enabled','POST',{enabled:true});
  const refresh=async()=>{app.wechat.catalog.start(aid,{refresh:true});await app.wechat.catalog.wait(aid);const catalog=app.wechat.catalog.read(aid);assert.equal(catalog.sync.status,'complete');assert.equal(catalog.items.length,state.catalogReady?products.size:0);};await refresh();
  const otherAid=(await request('/accounts','POST',{name:'另一合成店铺',platform:'wechat'})).id;
  app.db.prepare('INSERT INTO wechat_products VALUES (?,?,?,?,?,?,?)').run(otherAid,foreignId,'冬季加厚保暖长裤','FOREIGN',photo(foreignId),5,now());
  const cid=()=>app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=? AND open_id=?').get(aid,buyerId)?.conversation_id;
  const ingest=body=>{app.wechat.ingest(aid,{ToUserName:'gh_synthetic_semantic',FromUserName:buyerId,CreateTime:Math.floor(Date.now()/1000),MsgType:'event',Event:'commkf_send_msg_to_kf',
    msg_event:'EVENT_TYPE_SEND_MSG',msg_type:'text',msg_id:'synthetic-semantic-in-'+(++serial),text:{content:body}});return cid();};
  const latest=()=>{const row=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid());return row?{...row,meta:JSON.parse(row.meta)}:null;};
  const generate=async body=>{ingest(body);await app.wechat.generate(cid());await app.wechat.sync();return latest();};
  const add=(role,body,meta={})=>app.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run('synthetic-semantic-history-'+(++serial),cid(),role,body,JSON.stringify(meta),now());
  return {...app,aid,otherAid,state,calls,sent,semanticCalls,genericModels,products,cid,ingest,latest,generate,refresh,add,request};
}
function assertPants(f,result,before){
  assert.equal(result.meta.mode,'product-recommendation',result.body);assert.equal(result.meta.action,'answer',JSON.stringify({reply:result.body,reason:result.meta.reason,recommendation:result.meta.recommendation,shoppingTask:result.meta.shoppingTask}));assert.equal(result.meta.delivery,'sent');assert.equal(result.meta.productCard.id,pantsId);assert.equal(result.meta.productCard.accountId,f.aid);
  assert.equal(result.meta.recommendation.category,'裤子');assert.notEqual(result.meta.recommendation.preferences.length,'short');assert.notEqual(result.meta.handoffBlocking,true);assert.equal(result.meta.handoffCategory,undefined);
  assert.deepEqual(f.sent.slice(before).map(part=>part.msg_type),['text','product_share']);assert.equal(f.sent.at(-1).product_share.product_id,pantsId);
  assert.equal(f.db.prepare('SELECT status FROM wechat_outbox WHERE message_id=?').get(result.id).status,'sent');assert.equal(f.genericModels.length,0);
  assert.doesNotMatch(result.body,/退货|退款|补发|人工客服|您(?:之前|上次)买|您已(?:经)?买/);assert.equal(f.calls.some(call=>call.path==='/channels/ec/product/get'&&call.body.product_id===foreignId),false);
}

test('the exact dialect wear-background sentence replaces an old short-coat task with freshly verified pants and real product-share receipts',async t=>{
  const f=await fixture(t),coat=await f.generate('我在东北冬天特别冷，推荐一件短款保暖棉服');assert.equal(coat.meta.productCard.id,coatId);assert.equal(coat.meta.delivery,'sent');
  f.add('buyer','短款的就行');f.add('assistant','按短款棉服继续看。',{mode:'product-recommendation',action:'clarify',clarification:{kind:'shopping',category:'棉服'},recommendation:{category:'棉服',preferences:{...cold,length:'short'}}});
  const before=f.sent.length,result=await f.generate(original);assertPants(f,result,before);assert.equal(result.meta.recommendation.preferences.warmth,'high');
});

for(const question of ['以前那条旧裤子穿了好多年磨坏了，想买条新的加厚裤子，帮我推荐一下','我自己以前的裤子摔跤刮破了，不是你们店买的，东北冬天穿什么裤子合适，推荐一款'])test('personal old-clothing wear remains new shopping: '+question,async t=>{
  const f=await fixture(t),before=f.sent.length;assertPants(f,await f.generate(question),before);
});

test('a context-dependent dialect request really calls the semantic classifier before fresh same-store pants lookup and delivery',async t=>{
  const f=await fixture(t,{catalogReady:false}),first=await f.generate('我想看看裤子');assert.equal(first.meta.action,'clarify');assert.equal(first.meta.clarification.kind,'shopping');assert.equal(first.meta.delivery,'sent');
  f.state.catalogReady=true;await f.refresh();const before=f.sent.length,calls=f.calls.length,result=await f.generate(semanticProbe);assertPants(f,result,before);
  assert.ok(f.semanticCalls.some(context=>context.question===semanticProbe),'The hard-to-parse request must actually traverse the semantic provider');
  assert.equal(result.meta.shoppingTask.source,'shopping-task-interpreter');assert.equal(result.meta.shoppingTask.categoryKey,'pants');assert.equal(result.meta.shoppingTask.confidence,'high');
  assert.ok(result.meta.model);assert.deepEqual(result.meta.usage,{input:18,output:14,reasoning:0});
  const relevant=f.calls.slice(calls),modelIndex=relevant.findIndex(call=>call.path.includes('chat/completions')),productIndex=relevant.findIndex(call=>call.path==='/channels/ec/product/get'&&call.body.product_id===pantsId);
  assert.ok(modelIndex>=0&&productIndex>modelIndex,'An interpreted task still needs a new scoped official product read');
});

for(const semanticMode of ['failed','low'])test('a '+semanticMode+' semantic result clarifies locally without fabricating a card or falling through to another model',async t=>{
  const f=await fixture(t,{catalogReady:false,semanticMode});await f.generate('我想看看裤子');f.state.catalogReady=true;await f.refresh();const before=f.sent.length,result=await f.generate(semanticProbe);
  assert.ok(f.semanticCalls.some(context=>context.question===semanticProbe));assert.equal(result.meta.action,'clarify');assert.equal(result.meta.productCard,undefined);assert.equal(result.meta.productCards,undefined);
  assert.equal(result.meta.delivery,'sent');assert.deepEqual(f.sent.slice(before).map(part=>part.msg_type),['text']);assert.doesNotMatch(result.body,/人工客服|退货|退款/);assert.equal(f.genericModels.length,0);
});

test('a newly received defective store item remains genuine after-sales even when the buyer also asks for a new recommendation',async t=>{
  const f=await fixture(t),before=f.sent.length,result=await f.generate('我在你们家买的裤子今天刚收到就破了，你再推荐一款新裤子吧');
  assert.equal(result.meta.action,'handoff');assert.equal(result.meta.handoffCategory,'after-sales');assert.equal(result.meta.handoffBlocking,true);
  assert.equal(f.sent.slice(before).some(part=>part.msg_type==='product_share'),false);assert.equal(result.meta.productCard,undefined);
});

test('refund, invoice and explicit human requests cannot be overridden by a high-confidence shopping classification',async t=>{
  for(const [question,category]of [['我的旧裤子磨破了，推荐一款新的，另外帮我退款','after-sales'],['旧裤子穿坏了想买新裤子，帮我开发票','invoice'],['给我推荐新裤子，但我要找人工客服','manual']]){
    const f=await fixture(t),result=await f.generate(question);assert.equal(result.meta.action,'handoff');assert.equal(result.meta.handoffCategory,category);assert.equal(result.meta.handoffBlocking,true);
    assert.equal(f.sent.some(part=>part.msg_type==='product_share'),false);assert.equal(result.meta.productCard,undefined);
  }
});

test('a separate new-purchase topic can be answered while the genuine store-defect request stays pending and resumes on follow-up',async t=>{
  const f=await fixture(t),initial=await f.generate('刚收到你们家的裤子就破了，请核实质量问题');assert.equal(initial.meta.handoffCategory,'after-sales');const before=f.sent.length;
  const result=await f.generate('另外我以前的旧裤子穿坏了，也想买条新的加厚裤子，帮我推荐一下');assertPants(f,result,before);
  const pending=pendingHandoffs(await f.request('/bootstrap'));assert.equal(pending.some(row=>row.id===f.cid()&&row.handoffCategory==='after-sales'&&row.handoffBlocking===true),true);
  const stored=JSON.parse(f.db.prepare('SELECT meta FROM messages WHERE id=?').get(initial.id).meta);assert.equal(stored.handoffBlocking,true);assert.equal(stored.delivery,'sent');
  const resumed=await f.generate('之前那条裤子的质量问题处理好了吗');assert.equal(resumed.meta.action,'handoff');assert.equal(resumed.meta.handoffCategory,'after-sales');assert.equal(resumed.meta.handoffBlocking,true);
});

test('an erroneous old model after-sales wait for personal wear does not keep a later clear new-purchase question locked',async t=>{
  const f=await fixture(t);f.ingest(original);
  const trigger=f.db.prepare("SELECT id FROM messages WHERE conversation_id=? AND role='buyer' ORDER BY rowid DESC LIMIT 1").get(f.cid());
  f.add('assistant','请您稍等，您的售后问题需要人工核实。',{mode:'model',action:'handoff',handoffCategory:'after-sales',handoffBlocking:true,
    remote:true,delivery:'sent',sentAt:now(),replyTo:trigger.id});
  const before=f.sent.length,result=await f.generate('我说的是自己穿旧的裤子摔跤磨破了，我想买条新的加厚裤子，帮我推荐一下');
  assertPants(f,result,before);assert.equal(f.db.prepare('SELECT mode FROM conversations WHERE id=?').get(f.cid()).mode,'ai');
});

test('repeating the semantic recommendation after a genuine pants receipt excludes that product and sends only text when no new pants qualify',async t=>{
  const f=await fixture(t,{catalogReady:false});await f.generate('我想看看裤子');f.state.catalogReady=true;await f.refresh();
  const firstStart=f.sent.length,first=await f.generate(semanticProbe);assertPants(f,first,firstStart);
  const before=f.sent.length,semanticBefore=f.semanticCalls.length,result=await f.generate(semanticProbe);
  assert.equal(f.semanticCalls.length,semanticBefore+1,'The repeated dialect query must really traverse the classifier again');assert.equal(f.semanticCalls.at(-1).question,semanticProbe);
  assert.equal(result.meta.shoppingTask.source,'shopping-task-interpreter');assert.equal(result.meta.shoppingTask.categoryKey,'pants');assert.equal(result.meta.action,'answer');assert.equal(result.meta.delivery,'sent');
  assert.ok(result.meta.recommendation.excludeProductIds.includes(pantsId));assert.equal(result.meta.recommendation.continuation,true);
  assert.equal(result.meta.productCard,undefined);assert.equal(result.meta.productCards,undefined);assert.equal(result.meta.handoffCategory,undefined);
  assert.deepEqual(f.sent.slice(before).map(part=>part.msg_type),['text']);assert.equal(f.db.prepare('SELECT status FROM wechat_outbox WHERE message_id=?').get(result.id).status,'sent');
  assert.doesNotMatch(result.body,/人工客服|全店只有/);assert.equal(f.genericModels.length,0);
});

test('specific length, fabric and stock questions after a sent pants card are excluded from semantic recommendation routing',async t=>{
  const f=await fixture(t);const first=await f.generate('东北冬天特别冷，推荐一条加厚保暖裤子');assert.equal(first.meta.productCard.id,pantsId);assert.equal(first.meta.delivery,'sent');
  const history=f.db.prepare('SELECT id,role,body,meta FROM messages WHERE conversation_id=? ORDER BY rowid').all(f.cid()),semanticBefore=f.semanticCalls.length,sentBefore=f.sent.length;
  for(const question of ['这条裤长多少厘米？','衣长多少？','这款面料是什么？','这款黑色L还有现货吗？']){
    const localIntent=productShoppingIntent(question,history,{accountId:f.aid});
    assert.equal(shouldInterpretShopping({question,history,currentMessages:[],accountId:f.aid,localIntent,styling:null,requiredCategory:null,immediateCategory:null,hasCurrentAttachment:false}),false,question);
  }
  assert.equal(f.semanticCalls.length,semanticBefore);assert.equal(f.sent.length,sentBefore);
});

test('a hot-weather sport-shorts semantic request retains every condition and never sends the only winter thick long-pants candidate',async t=>{
  const f=await fixture(t,{catalogReady:false,semanticMode:'hot-sport'}),first=await f.generate('我想看看裤子');
  assert.equal(first.meta.action,'clarify');assert.equal(first.meta.clarification.kind,'shopping');assert.equal(first.meta.delivery,'sent');
  f.state.catalogReady=true;await f.refresh();
  const before=f.sent.length,callsBefore=f.calls.length,semanticBefore=f.semanticCalls.length,result=await f.generate(hotSemanticProbe);
  assert.equal(f.semanticCalls.length,semanticBefore+1,'The hot-weather dialect request must actually call the semantic classifier');
  assert.equal(f.semanticCalls.at(-1).question,hotSemanticProbe);
  assert.equal(result.meta.shoppingTask.categoryKey,'pants');assert.deepEqual(result.meta.shoppingTask.requestedPreferences,hotSport);
  assert.deepEqual(result.meta.recommendation.semanticTask.requestedPreferences,hotSport,'Persisted recommendation metadata must preserve the raw semantic constraints');
  for(const [key,value]of Object.entries(hotSport))assert.equal(result.meta.recommendation.preferences[key],value,key);
  assert.equal(result.meta.mode,'product-recommendation');assert.notEqual(result.meta.action,'handoff');assert.equal(result.meta.handoffCategory,undefined);
  assert.equal(result.meta.productCard,undefined);assert.equal(result.meta.productCards,undefined);assert.equal(result.meta.recommendation.verified,false);
  const relevant=f.calls.slice(callsBefore),modelIndex=relevant.findIndex(call=>call.path.includes('chat/completions')),pantsIndex=relevant.findIndex(call=>call.path==='/channels/ec/product/get'&&call.body.product_id===pantsId);
  assert.ok(modelIndex>=0&&pantsIndex>modelIndex,'The rejected winter candidate must still have its official current facts read after semantic interpretation');
  assert.equal(result.meta.delivery,'sent');assert.deepEqual(f.sent.slice(before).map(part=>part.msg_type),['text']);
  assert.equal(f.db.prepare('SELECT status FROM wechat_outbox WHERE message_id=?').get(result.id).status,'sent');
  assert.doesNotMatch(result.body,/人工客服|全店没有|全店只有/);assert.equal(f.genericModels.length,0);
});
