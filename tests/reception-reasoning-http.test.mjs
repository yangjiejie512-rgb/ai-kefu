import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {createApp} from '../server/app.mjs';
import {now,readSettings} from '../server/store.mjs';

const nativeProductId='1000000000000012345';
const careQuestion='要是蹭脏了，后面咋打理才不容易毁掉呀？';
const naturalReply='可以先手洗再阴干，不要烘干。';
const knowledgeArgs={task:'product-question',meaning:'ask-product-information',slots:{},subject:'care',query:'洗护 清洗 手洗 阴干 烘干'};
function callResponse(name,args,{body,index}){
  const message={role:'assistant',content:null,reasoning_content:'PRIVATE-SYNTHETIC-THINKING',tool_calls:[{id:'http-call-'+index,type:'function',function:{name,arguments:JSON.stringify(args)}}]};
  const usage={prompt_tokens:30,completion_tokens:15,completion_tokens_details:{reasoning_tokens:6}};
  if(!body.stream)return Response.json({choices:[{message,finish_reason:'tool_calls'}],usage});
  return new Response('data: '+JSON.stringify({choices:[{index:0,delta:{...message,tool_calls:message.tool_calls.map(call=>({index:0,...call}))},finish_reason:'tool_calls'}]})+'\n\ndata: '+JSON.stringify({choices:[],usage})+'\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
}
const finish=(reply=naturalReply,extra={})=>({reply,sourceIds:['o1s1'],answerType:'evidence',missingFields:[],...extra});

// Real owner sessions, native callback ingestion and HTTP previews; all
// business identities are synthetic and every upstream request is intercepted.
async function fixture(t){
  let secrets={},cookie,serial=0,onModel=null;const requests=[],models=[];
  const app=createApp({dbPath:':memory:',apiKey:'test-valid-key',enableSemanticReception:true,enableAutonomousReception:true,wechatDebounceMs:100000,
    channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},fetchImpl:async(input,options={})=>{
      const url=new URL(input),body=typeof options.body==='string'?JSON.parse(options.body):null;requests.push({url:url.origin+url.pathname,body});
      if(url.origin==='https://dashscope.aliyuncs.com'&&url.pathname==='/compatible-mode/v1/chat/completions'){
        const context={url,body,index:models.length+1};models.push(context);
        if(!body.tools?.some(tool=>tool.function.name==='respond_to_buyer')){
          // Invalid/unsupported free answers deliberately return to the old
          // evidence gate. Its isolated synthetic completion must also be
          // valid, so a fixture format error cannot masquerade as a 502 bug.
          assert.equal(body.tools,undefined,'Unexpected legacy tool execution');
          return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({action:'handoff',answerScope:'general',knowledgeCoverage:'missing',reply:'暂时没有足够的已核实资料，请人工核实。',sourceIds:[]})}}],usage:{prompt_tokens:10,completion_tokens:5}});
        }
        return onModel?onModel(context):context.index%2===1?callResponse('read_approved_knowledge',knowledgeArgs,context):callResponse('respond_to_buyer',finish(),context);
      }
      if(url.origin==='https://api.weixin.qq.com'&&url.pathname==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-http-token',expires_in:7200});
      if(url.origin==='https://api.weixin.qq.com'&&url.pathname==='/channels/ec/product/get'){
        assert.equal(body.product_id,nativeProductId);
        return Response.json({errcode:0,product:{product_id:nativeProductId,status:5,title:'合成日常穿着商品',spu_code:'TEST',head_imgs:[],attrs:[],desc_info:{desc:'',imgs:[]},skus:[]}});
      }
      assert.fail('Unexpected external request '+url.origin+url.pathname);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const origin='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,method='GET',body)=>{const response=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};};
  const access=await request('/access/status'),owner=await request('/access/setup','POST',{setupToken:access.data.setupToken,userId:'reasoning_http_owner',displayName:'合成店主',password:'synthetic-reasoning-owner-password'});
  assert.equal(owner.status,201);cookie=owner.cookie;
  const aid=(await request('/accounts','POST',{platform:'wechat',name:'合成自由接待店'})).data.id;
  const otherAid=(await request('/accounts','POST',{platform:'wechat',name:'另一合成店'})).data.id;
  assert.equal((await request('/wechat/'+aid+'/setup','POST',{})).status,200);
  assert.equal((await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticReasoningHttpSecret2026',relayUrl:'https://callback.example.invalid'})).status,200);
  assert.equal((await request('/settings','PATCH',{provider:'qwen',model:'qwen3.7-flash',enableThinking:true,thinkingBudget:1024})).status,200);
  const ingest=body=>{
    const value=typeof body==='string'?{msg_type:'text',text:{content:body}}:body;
    app.wechat.ingest(aid,{ToUserName:'gh_reasoning_http',FromUserName:'synthetic-http-buyer',CreateTime:Math.floor(Date.now()/1000),MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:'synthetic-native-'+(++serial),...value});
    const cid=app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid).conversation_id;
    return app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='buyer' ORDER BY rowid DESC LIMIT 1").get(cid);
  };
  const chat=async(question,{history=[],product=false}={})=>{
    const created=await request('/conversations','POST',{seatId:'seat-presale',accountId:aid,buyer:'合成HTTP买家'});assert.equal(created.status,201);const cid=created.data.id;
    const rows=[...history];if(product)rows.push(ingest({msg_type:'product_share',product_share:{product_id:nativeProductId}}));rows.push(ingest(question));
    for(const row of rows)app.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run(randomUUID(),cid,row.role||'buyer',row.body??row.text,typeof row.meta==='string'?row.meta:JSON.stringify(row.meta||{}),now());
    return cid;
  };
  const knowledge=({accountId=aid,status='approved',body='建议手洗后阴干，不可烘干。',title='日常洗护说明'}={})=>{
    const id=randomUUID();app.db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run(id,null,title,body,'常见问答',status,now(),now());app.db.prepare('INSERT INTO knowledge_accounts VALUES (?,?)').run(id,accountId);return id;
  };
  const rule=async value=>{const result=await request('/training/coach/rules','POST',{accountId:aid,status:'approved',...value});assert.equal(result.status,201,JSON.stringify(result.data));return result.data;};
  const preview=cid=>request('/conversations/'+cid+'/preview','POST',{});
  const assertOffline=()=>{assert.equal(app.db.prepare('SELECT enabled FROM wechat_connections WHERE account_id=?').get(aid).enabled,0);assert.equal(app.db.prepare('SELECT count(*) n FROM wechat_outbox').get().n,0);assert.equal(requests.some(row=>/sendmsg|sensitiveinfo|address\/update|merchantnotes|open-cli/.test(row.url)),false);};
  return {...app,request,preview,chat,knowledge,rule,ingest,aid,otherAid,models,requests,assertOffline,setModel:callback=>{onModel=callback;}};
}

test('HTTP autonomous reception understands an unfamiliar care question, reads same-shop approved knowledge and answers naturally with evidence aliases',async t=>{
  const f=await fixture(t),kid=f.knowledge(),cid=await f.chat(careQuestion),before=JSON.stringify(readSettings(f.db));
  const health=await f.request('/health');assert.equal(health.data.receptionReasoning,'bounded-agent-v1');
  const result=await f.preview(cid);assert.equal(result.status,200);assert.equal(result.data.action,'answer');assert.equal(result.data.reply,naturalReply);
  assert.notEqual(result.data.reply,f.db.prepare('SELECT body FROM knowledge WHERE id=?').get(kid).body);assert.ok(result.data.sources.some(source=>source.id===kid));
  assert.equal(result.data.autonomousReception.readOnly,true);assert.equal(result.data.autonomousReception.rounds,2);assert.equal(f.models.length,2);
  const first=f.models[0].body;assert.equal(first.model,'qwen3.7-flash');assert.equal(first.enable_thinking,true);assert.equal(first.thinking_budget,1024);assert.equal(first.max_completion_tokens,1724);assert.equal(first.tool_choice,'auto');
  const followup=f.models[1].body.messages.find(message=>message.role==='tool');assert.ok(followup);const observed=JSON.parse(followup.content);
  assert.equal(observed.action,'facts');assert.equal(observed.sources[0].id,'o1s1');assert.match(observed.sources[0].body,/手洗/);assert.equal(followup.content.includes(kid),false);
  assert.equal(JSON.stringify(result.data).includes('PRIVATE-SYNTHETIC-THINKING'),false);assert.equal(JSON.stringify(readSettings(f.db)),before);f.assertOffline();
});

test('HTTP knowledge planning cannot borrow other-shop or unapproved care facts',async t=>{
  const f=await fixture(t);f.knowledge({accountId:f.otherAid,body:'只能干洗。FOREIGN-CARE-SENTINEL'});f.knowledge({status:'draft',body:'必须机洗。DRAFT-CARE-SENTINEL'});
  const result=await f.preview(await f.chat(careQuestion));assert.equal(result.status,200);
  for(const value of [JSON.stringify(result.data),...f.models.map(model=>JSON.stringify(model.body))])assert.doesNotMatch(value,/FOREIGN-CARE|DRAFT-CARE/);
  const observed=f.models[1]?.body.messages.find(message=>message.role==='tool');assert.ok(observed);assert.deepEqual(JSON.parse(observed.content).sources,[]);
  assert.notEqual(result.data.reply,naturalReply);f.assertOffline();
});

test('HTTP native SSE tool responses use the selected streaming model without exposing its reasoning',async t=>{
  const f=await fixture(t);f.knowledge();
  assert.equal((await f.request('/settings','PATCH',{provider:'qwen',model:'qwen3.8-2.4t-a95b',enableThinking:true,thinkingBudget:1024})).status,200);
  const result=await f.preview(await f.chat(careQuestion));assert.equal(result.status,200);assert.equal(result.data.reply,naturalReply);assert.equal(result.data.autonomousReception.rounds,2);
  assert.equal(f.models.length,2);assert.ok(f.models.every(call=>call.body.stream===true&&call.body.model==='qwen3.8-2.4t-a95b'));assert.equal(JSON.stringify(result.data).includes('PRIVATE-SYNTHETIC-THINKING'),false);f.assertOffline();
});

test('HTTP fixed answers, approved QA and approved handoff keep exact priority without entering the new reasoner',async t=>{
  const f=await fixture(t);f.db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run('synthetic-http-fixed','["店主原文测试"]','店主原文保持不变。','exact',1,now(),now());
  const qa=await f.rule({type:'qa',title:'原收纳问答',question:'这件衣服如何收纳？',answer:'晾干后平铺折叠，放在干燥处。'});
  await f.rule({type:'handoff',title:'团体定制人工约定',keywords:['团体定制'],content:'需要人工核实。'});
  for(const [question,expected,reply]of [['店主原文测试','fixed','店主原文保持不变。'],[qa.question,'training-qa',qa.answer],['我想咨询团体定制','training-rule',null]]){
    const result=await f.preview(await f.chat(question));assert.equal(result.status,200);assert.equal(result.data.mode,expected);if(reply)assert.equal(result.data.reply,reply);else assert.equal(result.data.action,'handoff');
  }
  assert.equal(f.models.length,0);f.assertOffline();
});

test('HTTP missing-product clarification is direct and a current native product reference is retained instead of requested again',async t=>{
  const f=await fixture(t);f.knowledge();
  f.setModel(context=>callResponse('respond_to_buyer',finish('您想了解哪一款呢？可以发一下商品卡片。',{sourceIds:[],answerType:'clarify',missingFields:['product']}),context));
  const missing=await f.preview(await f.chat('这个平时怎么打理？'));assert.equal(missing.status,200);assert.equal(missing.data.action,'clarify');assert.match(missing.data.reply,/商品卡片/);assert.equal(f.models.length,1);
  const offset=f.models.length;f.setModel(context=>context.index===offset+1?callResponse('read_approved_knowledge',knowledgeArgs,context):callResponse('respond_to_buyer',finish(),context));
  const known=await f.preview(await f.chat('刚才那件，蹭脏以后应该怎么打理？',{product:true}));assert.equal(known.status,200);assert.equal(known.data.action,'answer');assert.equal(known.data.reply,naturalReply);assert.doesNotMatch(known.data.reply,/发.*商品卡|哪一款|重新提供/);
  const input=JSON.parse(f.models[offset].body.messages[1].content);assert.equal(input.state.currentProduct.referencePresent,true);assert.equal(JSON.stringify(input).includes(nativeProductId),false);f.assertOffline();
});

test('HTTP final validation rejects a model trying to ask for an already known product again',async t=>{
  const f=await fixture(t);f.knowledge();
  f.setModel(context=>callResponse('respond_to_buyer',finish('您想了解哪一款呢？可以发一下商品卡片。',{sourceIds:[],answerType:'clarify',missingFields:['product']}),context));
  const result=await f.preview(await f.chat('我就是问刚才那件的日常打理方法',{product:true}));assert.equal(result.status,200);
  assert.notEqual(result.data.reply,'您想了解哪一款呢？可以发一下商品卡片。');f.assertOffline();
});

test('HTTP owner model-setting changes while planning invalidate the whole reply with epoch conflict',async t=>{
  const f=await fixture(t);f.knowledge();let entered,release;const ready=new Promise(resolve=>{entered=resolve;}),hold=new Promise(resolve=>{release=resolve;});
  f.setModel(async context=>{entered();await hold;return callResponse('read_approved_knowledge',knowledgeArgs,context);});
  const cid=await f.chat(careQuestion),pending=f.preview(cid);await ready;
  const changed=await f.request('/settings','PATCH',{thinkingBudget:2048});assert.equal(changed.status,200);release();
  const result=await pending;assert.equal(result.status,409);assert.match(result.data.error,/变化|变更|过期/);assert.equal(f.models.length,1);
  assert.equal(f.db.prepare("SELECT count(*) n FROM messages WHERE conversation_id=? AND role='assistant'").get(cid).n,0);f.assertOffline();
});

test('HTTP knowledge approval changes after a read but before final completion prevent a stale answer',async t=>{
  const f=await fixture(t),kid=f.knowledge();let entered,release;const ready=new Promise(resolve=>{entered=resolve;}),hold=new Promise(resolve=>{release=resolve;});
  f.setModel(async context=>{if(context.index===1)return callResponse('read_approved_knowledge',knowledgeArgs,context);entered();await hold;return callResponse('respond_to_buyer',finish(),context);});
  const cid=await f.chat(careQuestion),pending=f.preview(cid);await ready;
  const changed=await f.request('/knowledge/'+kid,'PUT',{productId:null,title:'日常洗护说明',body:'建议手洗后阴干，不可烘干。',kind:'常见问答',status:'draft',scopeType:'account',platformId:'wechat',accountId:f.aid});assert.equal(changed.status,200);release();
  const result=await pending;assert.equal(result.status,409);assert.equal(f.models.length,2);
  assert.equal(f.db.prepare("SELECT count(*) n FROM messages WHERE conversation_id=? AND role='assistant'").get(cid).n,0);f.assertOffline();
});
