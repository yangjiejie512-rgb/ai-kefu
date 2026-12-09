import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';
import {now} from '../server/store.mjs';
import {HUMAN_LEARNING_BEHAVIORS} from '../server/human-learning-model.mjs';

const pid='100000073001',question='米白M那份现在还能安排不？';
const safeProposal={kind:'clarification',behavior:'retain-known-context',task:'product-stock',title:'沿用买家选择',intent:'买家继续询问同款的所选规格',suggestion:'沿用前文，只追问确实缺失的信息'};
const protectedSnapshot=db=>Object.fromEntries(['settings','knowledge','knowledge_accounts','knowledge_platforms','fixed_replies','training_samples','training_sample_actions','training_coach_rules','channel_accounts','kuaimai_inventory_binding'].map(name=>[name,JSON.stringify(db.prepare('SELECT * FROM '+name+' ORDER BY rowid').all())]));

// Real app, HTTP login/owner authorization, native callbacks, human send queue
// and AI outbox; every remote call is intercepted with synthetic data.
async function fixture(t,{extract,onPlan}={}){
  let saved={},serial=0,ownerCookie;const models=[],extractions=[],sent=[],calls=[];
  const product={product_id:pid,status:5,title:'合成人工学习验证外套',spu_code:'07300',head_imgs:[],attrs:[],desc_info:{desc:'规格以当前官方参数为准。',imgs:[]},size_chart:{enable:false},spu_deliver_info:{is_spu_range:0},skus:[{sku_id:'73001',status:5,sku_code:'07300-米白-M',sku_attrs:[{attr_key:'颜色分类',attr_value:'米白色'},{attr_key:'尺码',attr_value:'M'}],sku_deliver_info:{stock_type:0}}]};
  const app=createApp({dbPath:':memory:',seed:false,enableSemanticReception:true,enableHumanLearning:false,apiKey:'synthetic-learning-integration-model-key',providerApiKeys:{kimi:'',doubao:''},wechatDebounceMs:1_000_000,
    humanLearningOptions:{extract:async input=>{extractions.push(structuredClone(input));return extract?extract(input):{ok:true,proposals:[safeProposal],usage:{input:20,output:5}};}},
    channelSecretStore:{available:true,load:()=>saved,save:value=>{saved=structuredClone(value);}},
    fetchImpl:async(input,options={})=>{
      const url=new URL(input),body=typeof options.body==='string'?JSON.parse(options.body):null;calls.push({path:url.pathname,body});
      if(url.hostname==='dashscope.aliyuncs.com'){
        models.push(body);assert.ok(Array.isArray(body.tools),'Semantic reception must use function tools');
        if(body.tool_choice==='none'){
          const value=JSON.parse(body.messages.findLast(message=>message.role==='tool').content);
          return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({useVerifiedReply:true,sourceIds:value.sources.map(source=>source.id)})}}],usage:{prompt_tokens:15,completion_tokens:4}});
        }
        await onPlan?.(body);
        return Response.json({choices:[{finish_reason:'tool_calls',message:{content:null,tool_calls:[{id:'synthetic-learning-tool-'+models.length,type:'function',function:{name:'query_current_stock',arguments:JSON.stringify({task:'product-stock',meaning:'check-availability',slots:{color:'米白',size:'M'}})}}]}}],usage:{prompt_tokens:20,completion_tokens:5}});
      }
      if(url.pathname==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-learning-integration-platform-token',expires_in:7200});
      if(url.pathname==='/relay/pull')return Response.json({items:[],verifiedAt:now()});
      if(url.pathname==='/relay/ack')return Response.json({ok:true});
      if(url.pathname==='/channels/ec/product/list/get')return Response.json({errcode:0,product_ids:[],next_key:'',total_num:0});
      if(url.pathname==='/channels/ec/product/get'){assert.equal(body.product_id,pid);return Response.json({errcode:0,product:structuredClone(product)});}
      if(url.pathname==='/channels/ec/product/stock/batchget')return Response.json({errcode:0,data:{spu_stock_list:[{product_id:pid,sku_stock:[{sku_id:'73001',normal_stock_num:0}]}]}});
      if(url.pathname==='/channels/ec/product/h5url/get')return Response.json({errcode:0,product_h5url:'https://store.weixin.qq.com/shop/a/synthetic-learning-item'});
      if(url.pathname==='/channels/ec/order/list/get')return Response.json({errcode:0,order_id_list:[],has_more:false,next_key:''});
      if(url.pathname==='/channels/ec/commkf/sendmsg'){sent.push(structuredClone(body));return Response.json({errcode:0,msg_id:'synthetic-learning-receipt-'+sent.length});}
      assert.fail('Unexpected isolated learning-integration request '+url.hostname+url.pathname);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const origin='http://127.0.0.1:'+app.server.address().port;
  async function request(path,method='GET',value,cookie=ownerCookie){const response=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},...(value===undefined?{}:{body:JSON.stringify(value)})});return {status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};}
  const initial=await request('/access/status'),created=await request('/access/setup','POST',{userId:'learning_integration_owner',password:'synthetic-learning-owner-password',setupToken:initial.data.setupToken});assert.equal(created.status,201);ownerCookie=created.cookie;
  const account=await request('/accounts','POST',{platform:'wechat',name:'合成人工学习店'});assert.equal(account.status,201);const aid=account.data.id;
  for(const [path,method,value] of [['/wechat/'+aid+'/setup','POST',{}],['/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticLearningIntegrationSecret',relayUrl:'https://callback.example.com'}],['/wechat/'+aid+'/check','POST',{}],['/wechat/'+aid+'/enabled','POST',{enabled:true}]]){const result=await request(path,method,value);assert.equal(result.status,200,JSON.stringify(result.data));}
  function ingest(value,buyer){app.wechat.ingest(aid,{ToUserName:'gh_synthetic_learning',FromUserName:buyer,CreateTime:Math.floor(Date.now()/1000),MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:'synthetic-learning-in-'+(++serial),...(typeof value==='string'?{msg_type:'text',text:{content:value}}:value)});return app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=? AND open_id=?').get(aid,buyer).conversation_id;}
  async function source(){const buyer='synthetic-learning-source-'+(++serial),cid=ingest(question,buyer);assert.equal((await request('/conversations/'+cid+'/takeover','POST',{mode:'human'})).status,200);const human=await request('/conversations/'+cid+'/messages','POST',{role:'human',body:'您想选哪个尺码呢？'});assert.equal(human.status,200);return {cid,id:human.data.id};}
  async function learn(){const row=await source();await app.wechat.sync();assert.equal(app.db.prepare('SELECT status FROM wechat_outbox WHERE message_id=?').get(row.id).status,'sent');const result=await request('/training/human-learning/process','POST',{});assert.equal(result.status,200,JSON.stringify(result.data));const entries=await request('/training/human-learning');assert.equal(entries.status,200);assert.equal(entries.data.items.length,1);return {...row,entry:entries.data.items[0]};}
  async function query(){const buyer='synthetic-learning-query-'+(++serial),cid=ingest({msg_type:'product_share',product_share:{product_id:pid}},buyer);ingest(question,buyer);await app.wechat.generate(cid);await app.wechat.sync();const row=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid);assert.ok(row);return {...row,meta:JSON.parse(row.meta)};}
  function localConversation(text,mode='ai'){const cid='synthetic-learning-local-'+(++serial),stamp=now();app.db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run(cid,'合成本地买家',null,'seat-presale',mode,0,stamp);app.db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run(cid,aid);app.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run('synthetic-learning-local-message-'+serial,cid,'buyer',text,'{}',stamp);return cid;}
  return {...app,request,ownerCookie,aid,models,extractions,sent,calls,source,learn,query,ingest,localConversation};
}

test('successful human delivery is learned through the owner API and supplied as scoped non-authoritative context to actual semantic reception',async t=>{
  const f=await fixture(t),source=await f.source();
  assert.equal(f.db.prepare('SELECT status FROM wechat_outbox WHERE message_id=?').get(source.id).status,'queued');
  const pending=await f.request('/training/human-learning/process','POST',{});assert.equal(pending.status,200);assert.equal(f.extractions.length,0);
  await f.wechat.sync();const processed=await f.request('/training/human-learning/process','POST',{});assert.equal(processed.status,200);assert.equal(f.extractions.length,1);
  const learned=await f.request('/training/human-learning');assert.equal(learned.data.items.length,1);const entry=learned.data.items[0];assert.equal(entry.status,'active');assert.equal(entry.source.messageId,source.id);
  const before=protectedSnapshot(f.db),manual=f.db.prepare('SELECT mode,version FROM conversations WHERE id=?').get(source.cid),reply=await f.query();
  assert.equal(reply.meta.semanticReception.task,'product-stock');assert.equal(reply.meta.delivery,'sent');assert.equal(f.models.length,2);
  const request=JSON.parse(f.models[0].messages[1].content),examples=request.state.humanReceptionExamples;
  assert.equal(examples.length,1);assert.equal(examples[0].principle,HUMAN_LEARNING_BEHAVIORS['retain-known-context']);assert.equal(examples[0].task,'product-stock');
  assert.deepEqual(Object.keys(examples[0]).sort(),['intent','principle','question','reply','task']);
  assert.doesNotMatch(JSON.stringify(examples),new RegExp([f.aid,entry.id,source.id,source.cid,'synthetic-learning-source'].join('|')));
  assert.equal(examples[0].suggestion,undefined);assert.equal(examples[0].sourceIds,undefined);assert.match(f.models[0].messages[0].content,/非权威|不证明/);
  assert.deepEqual(protectedSnapshot(f.db),before);assert.deepEqual(f.db.prepare('SELECT mode,version FROM conversations WHERE id=?').get(source.cid),manual);
});

test('pausing, resuming and deleting an experience immediately controls whether it reaches the next planner request',async t=>{
  const f=await fixture(t),{entry}=await f.learn();
  await f.query();assert.equal(JSON.parse(f.models.at(-2).messages[1].content).state.humanReceptionExamples.length,1);
  assert.equal((await f.request('/training/human-learning/entries/'+entry.id,'PUT',{status:'paused'})).status,200);
  await f.query();assert.equal(JSON.parse(f.models.at(-2).messages[1].content).state.humanReceptionExamples,undefined);
  assert.equal((await f.request('/training/human-learning/entries/'+entry.id,'PUT',{status:'active'})).status,200);
  assert.equal((await f.request('/training/human-learning/config','PUT',{enabled:false})).status,200);
  await f.query();assert.equal(JSON.parse(f.models.at(-2).messages[1].content).state.humanReceptionExamples,undefined);
  assert.equal((await f.request('/training/human-learning/config','PUT',{enabled:true})).status,200);
  assert.equal((await f.request('/training/human-learning/entries/'+entry.id,'DELETE')).status,200);
  await f.query();assert.equal(JSON.parse(f.models.at(-2).messages[1].content).state.humanReceptionExamples,undefined);
});

test('learned cases never replace saved fixed wording or current manual/operation gates',async t=>{
  const f=await fixture(t);await f.learn();const stamp=now(),text='  已审核原文\n保留换行。  ';
  f.db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run('synthetic-learning-fixed',JSON.stringify([question,'帮我退款']),text,'exact',1,stamp,stamp);
  const fixed=f.localConversation(question),refund=f.localConversation('帮我退款'),human=f.localConversation(question,'human'),before=protectedSnapshot(f.db);
  const result=await f.request('/conversations/'+fixed+'/preview','POST',{});assert.equal(result.status,200);assert.equal(result.data.mode,'fixed');assert.equal(result.data.reply,text);assert.equal(result.data.usage,null);
  const operation=await f.request('/conversations/'+refund+'/preview','POST',{});assert.equal(operation.status,200);assert.equal(operation.data.action,'handoff');assert.equal(operation.data.handoffBlocking,true);
  assert.equal((await f.request('/conversations/'+human+'/preview','POST',{})).status,409);assert.equal(f.models.length,0);assert.deepEqual(protectedSnapshot(f.db),before);
});

test('human-learning HTTP management remains owner-only and requires the existing authenticated session',async t=>{
  const f=await fixture(t);const staff=await f.request('/access/users','POST',{userId:'learning_integration_staff',displayName:'合成员工',password:'synthetic-learning-staff-password'});assert.equal(staff.status,201);
  const login=await f.request('/access/login','POST',{userId:'learning_integration_staff',password:'synthetic-learning-staff-password'},'');assert.equal(login.status,200);
  for(const [path,method,value] of [['/training/human-learning','GET'],['/training/human-learning/config','PUT',{enabled:false}],['/training/human-learning/process','POST',{}],['/training/human-learning/entries/nonexistent','PUT',{status:'paused'}],['/training/human-learning/entries/nonexistent','DELETE']]){
    assert.equal((await f.request(path,method,value,login.cookie)).status,403);assert.equal((await f.request(path,method,value,'')).status,401);
  }
});

test('HTTP pause followed by resume invalidates an extraction that began under the older configuration',async t=>{
  let release,entered;const gate=new Promise(resolve=>{release=resolve;}),ready=new Promise(resolve=>{entered=resolve;});
  const f=await fixture(t,{extract:async()=>{entered();await gate;return {ok:true,proposals:[safeProposal]};}});
  await f.source();await f.wechat.sync();const before=protectedSnapshot(f.db),work=f.request('/training/human-learning/process','POST',{});
  try{
    await ready;
    assert.equal((await f.request('/training/human-learning/config','PUT',{enabled:false})).status,200);
    assert.equal((await f.request('/training/human-learning/config','PUT',{enabled:true})).status,200);
  }finally{release();}
  const result=await work;assert.equal(result.status,200);const current=await f.request('/training/human-learning');assert.equal(current.status,200);assert.equal(current.data.items.length,0);assert.equal(current.data.sources.retry,1);assert.deepEqual(protectedSnapshot(f.db),before);
});

for(const mutation of ['pause-entry','pause-learning','delete-entry'])test('owner '+mutation+' during reception invalidates a draft that had already received the revoked example',async t=>{
  let release,entered,first=true;const gate=new Promise(resolve=>{release=resolve;}),ready=new Promise(resolve=>{entered=resolve;});
  const f=await fixture(t,{onPlan:async()=>{if(first){first=false;entered();await gate;}}}),{entry}=await f.learn();
  const buyer='synthetic-learning-revoked-case-buyer',cid=f.ingest({msg_type:'product_share',product_share:{product_id:pid}},buyer);f.ingest(question,buyer);
  const work=f.wechat.generate(cid);
  try{
    await ready;
    const result=mutation==='pause-learning'?await f.request('/training/human-learning/config','PUT',{enabled:false}):mutation==='pause-entry'?await f.request('/training/human-learning/entries/'+entry.id,'PUT',{status:'paused'}):await f.request('/training/human-learning/entries/'+entry.id,'DELETE');
    assert.equal(result.status,200);
  }finally{release();}
  await work;
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM messages WHERE conversation_id=? AND role='assistant'").get(cid).n,0,'A response planned with revoked experience must be discarded before entering outbox');
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM wechat_outbox WHERE conversation_id=?').get(cid).n,0);
  await f.wechat.generate(cid);await f.wechat.sync();
  assert.equal(JSON.parse(f.models.at(-2).messages[1].content).state.humanReceptionExamples,undefined);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM messages WHERE conversation_id=? AND role='assistant'").get(cid).n,1);
});

test('pausing learning cancels a queued AI response that was prepared with the now-disabled experience',async t=>{
  const f=await fixture(t);await f.learn();const beforeSent=f.sent.length,buyer='synthetic-learning-queued-revocation';
  const cid=f.ingest({msg_type:'product_share',product_share:{product_id:pid}},buyer);f.ingest(question,buyer);await f.wechat.generate(cid);
  const queued=f.db.prepare("SELECT * FROM wechat_outbox WHERE conversation_id=? AND kind='ai'").get(cid);assert.equal(queued.status,'queued');
  assert.equal((await f.request('/training/human-learning/config','PUT',{enabled:false})).status,200);await f.wechat.sync();
  assert.equal(f.db.prepare('SELECT status FROM wechat_outbox WHERE id=?').get(queued.id).status,'cancelled');assert.equal(f.sent.length,beforeSent);
  assert.equal(JSON.parse(f.db.prepare('SELECT meta FROM messages WHERE id=?').get(queued.message_id).meta).delivery,'cancelled');
});
