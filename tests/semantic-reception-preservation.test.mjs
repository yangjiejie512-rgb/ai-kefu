import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';
import {now,readSettings} from '../server/store.mjs';
import {approvedDispatchPolicy} from '../server/product-dispatch-policy.mjs';

const pid='100019597088',nativeM='32001',nativeL='32002';
const codeM='09597-米灰色-M',codeL='09597-米灰色-L';
const employeeToken='synthetic-semantic-preservation-employee-token';
const identity={companyId:'123',companyName:'合成公司',staffId:'456',name:'合成员工'};
const warehouse={id:'10',companyId:'123',name:'合成仓库',status:1,type:0};
const snapshots=db=>({
  tables:Object.fromEntries(['settings','knowledge','knowledge_accounts','knowledge_platforms','fixed_replies','training_coach_rules','channel_accounts'].map(table=>[table,JSON.stringify(db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all())])),
  manual:JSON.stringify(db.prepare("SELECT * FROM conversations WHERE mode='human' ORDER BY id").all()),
  connections:JSON.stringify(db.prepare('SELECT account_id,app_id,relay_url,enabled,callback_url,verify_after FROM wechat_connections ORDER BY account_id').all()),
  warehouse:JSON.stringify(db.prepare('SELECT account_id,company_id,warehouse_id,warehouse_name,enabled,generation FROM kuaimai_inventory_binding ORDER BY singleton').all()),
});

// Full application reception is enabled, but every model/platform/ERP request
// is intercepted. Every credential and all business rows are synthetic.
async function fixture(t,{platform=false,dispatch=false,recommendation=false,interpretation='actual-store-problem'}={}){
  let serial=0,cookie,aid,saved={};const requests=[],models=[],sent=[];
  let employee=platform?{accessToken:employeeToken,erpUrl:'https://erpa.superboss.cc/',identity,verifiedAt:now()}:null;
  const product={product_id:pid,status:5,title:'09597 合成冬季外套',spu_code:'09597',head_imgs:[],attrs:[],desc_info:{desc:'本款规格以当前官方参数为准。',imgs:[]},size_chart:{enable:false},spu_deliver_info:{is_spu_range:0},
    skus:[{sku_id:nativeM,status:5,sku_code:codeM,stock_num:9959,sku_attrs:[{attr_key:'颜色分类',attr_value:'米灰'},{attr_key:'尺码',attr_value:'M'}],sku_deliver_info:{stock_type:dispatch?1:0,full_payment_presale_delivery_type:0,full_payment_presale_delivery_time:dispatch?15:0}},
      {sku_id:nativeL,status:5,sku_code:codeL,stock_num:9959,sku_attrs:[{attr_key:'颜色分类',attr_value:'米灰'},{attr_key:'尺码',attr_value:'L'}],sku_deliver_info:{stock_type:0}}]};
  const stockRows=[['12',codeM,0],['13',codeL,7]].map(([sysSkuId,skuOuterId,available])=>({skuOuterId,outerId:'09597',sysItemId:'11',sysSkuId,wareHouseId:'10',availableStock:0,availableStockSum:0,lockStock:0,purchaseNum:999,presellNum:999,virtualStock:999,
    detail4TotalStockList:[{sysItemId:'11',sysSkuId,warehouseId:'10',availableNum:available,totalNum:available,lockNum:0}]}));
  const app=createApp({dbPath:':memory:',seed:false,enableSemanticReception:true,apiKey:'synthetic-semantic-preservation-key',providerApiKeys:{kimi:'',doubao:''},wechatDebounceMs:1_000_000,
    channelSecretStore:{available:true,load:()=>saved,save:value=>{saved=structuredClone(value);}},
    kuaimaiEmployeeSecretStore:{available:true,load:()=>structuredClone(employee),save:value=>{employee=structuredClone(value);}},
    fetchImpl:async(input,options={})=>{
      const url=new URL(input),body=typeof options.body==='string'?JSON.parse(options.body):null,entry={path:url.pathname,body};requests.push(entry);
      if(url.hostname==='dashscope.aliyuncs.com'){
        models.push(body);assert.equal(platform||recommendation,true,'Protected saved responses must remain local');
        if(!body.tools){
          assert.equal(recommendation,true);
          if(interpretation===null)return Response.json({error:{message:'synthetic interpretation unavailable'}},{status:503});
          const value=interpretation==='ambiguous'?{task:'ambiguous',categoryKey:null,preferences:{},confidence:'high',reason:'insufficient-context'}:{task:'actual-store-problem',categoryKey:'outerwear',preferences:{},confidence:'high',reason:'received-store-defect'};
          return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}]});
        }
        assert.ok(body.tools.some(tool=>tool.function.name==='query_current_stock'));
        if(body.tool_choice==='none'){
          const result=JSON.parse(body.messages.findLast(message=>message.role==='tool').content);
          return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({useVerifiedReply:true,sourceIds:result.sources.map(source=>source.id)})}}],usage:{prompt_tokens:20,completion_tokens:5}});
        }
        assert.ok(Array.isArray(body.tools),'The enabled planner must use actual function tools');
        const action=recommendation?{name:'search_shop_products',args:{task:'recommendation',meaning:'find-products',slots:{},categoryKey:'outerwear'}}:{name:'query_current_stock',args:{task:dispatch?'product-dispatch':'product-stock',meaning:dispatch?'check-dispatch-time':'check-availability',slots:{color:'米灰',size:'M'}}};
        return Response.json({choices:[{finish_reason:'tool_calls',message:{content:null,tool_calls:[{id:'synthetic-preservation-tool',type:'function',function:{name:action.name,arguments:JSON.stringify(action.args)}}]}}],usage:{prompt_tokens:20,completion_tokens:5}});
      }
      assert.equal(platform,true,'A local preserved decision must not query a remote service');
      if(url.href==='https://open-cli.kuaimai.com/api/forward'){
        assert.equal(new Headers(options.headers).get('accessToken'),employeeToken);assert.equal(body.method,'GET');
        if(body.path==='/user/info')return Response.json({result:1,data:identity});
        assert.equal(body.companyId,'123');
        if(body.path==='/print/warehouse/list')return Response.json({result:1,data:{list:[warehouse]}});
        if(body.path==='/item/stock/queryList')return Response.json({result:1,suc:true,data:{list:stockRows.filter(row=>body.queryParams.skuOuterId.split(',').includes(row.skuOuterId)).map(({detail4TotalStockList,...row})=>row)}});
        if(body.path==='/stock/alarm/queryListV2')return Response.json({result:1,suc:true,data:{list:stockRows}});
        assert.fail('Unexpected ERP action '+body.path);
      }
      if(url.pathname==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-preservation-platform-token',expires_in:7200});
      if(url.pathname==='/relay/pull')return Response.json({items:[],verifiedAt:now()});
      if(url.pathname==='/relay/ack')return Response.json({ok:true});
      if(url.pathname==='/channels/ec/product/list/get')return Response.json({errcode:0,product_ids:[],total_num:0,next_key:''});
      if(url.pathname==='/channels/ec/product/get'){assert.equal(body.product_id,pid);assert.equal(body.data_type,1);return Response.json({errcode:0,product:structuredClone(product)});}
      if(url.pathname==='/channels/ec/product/stock/batchget'){assert.deepEqual(body,{product_id:[pid],stock_type:0});return Response.json({errcode:0,data:{spu_stock_list:[{product_id:pid,sku_stock:[{sku_id:nativeM,normal_stock_num:9959},{sku_id:nativeL,normal_stock_num:9959}]}]}});}
      if(url.pathname==='/channels/ec/product/h5url/get')return Response.json({errcode:0,product_h5url:'https://store.weixin.qq.com/shop/a/synthetic-preservation-product'});
      if(url.pathname==='/channels/ec/order/list/get')return Response.json({errcode:0,order_id_list:[],has_more:false,next_key:''});
      if(url.pathname==='/channels/ec/commkf/sendmsg'){sent.push(body);return Response.json({errcode:0,msg_id:'synthetic-preservation-receipt-'+sent.length});}
      assert.fail('Unexpected intercepted service '+url.hostname+url.pathname);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const base='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,method='GET',value)=>{const response=await fetch(base+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},...(value===undefined?{}:{body:JSON.stringify(value)})});return {status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};};
  const health=await request('/health');assert.equal(health.data.receptionPlanning,'semantic-tools-v1');
  aid='synthetic-semantic-preservation-shop';app.db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(aid,'wechat',aid,'','',now(),now());
  const createConversation=(question,{mode='ai',history=[]}={})=>{
    const cid='preservation-chat-'+(++serial),stamp=now();
    app.db.prepare('INSERT INTO conversations (id,buyer,product_id,seat_id,mode,version,created_at) VALUES (?,?,?,?,?,?,?)').run(cid,'合成买家',null,'seat-presale',mode,0,stamp);
    app.db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run(cid,aid);
    for(const [index,row]of [...history,{role:'buyer',body:question}].entries())app.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run(cid+'-'+index,cid,row.role,row.body,JSON.stringify(row.meta||{}),stamp);
    return cid;
  };
  const fixed=(id,questions,reply)=>app.db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run(id,JSON.stringify(questions),reply,'exact',1,now(),now());
  const makeOwner=async()=>{const status=await request('/access/status'),setup=await request('/access/setup','POST',{username:'preservation_owner',password:'synthetic-preservation-owner-password',setupToken:status.data.setupToken});assert.equal(setup.status,201);cookie=setup.cookie;};
  const rule=async input=>{const result=await request('/training/coach/rules','POST',{status:'approved',accountId:aid,...input});assert.equal(result.status,201,JSON.stringify(result.data));return result.data;};
  if(platform){
    for(const [path,method,value]of [['/wechat/'+aid+'/setup','POST',{}],['/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticPreservationSecret2026',relayUrl:'https://callback.example.com'}],['/wechat/'+aid+'/check','POST',{}],['/wechat/'+aid+'/enabled','POST',{enabled:true}],['/erp/kuaimai/inventory','PUT',{accountId:aid,warehouseId:'10',enabled:true}]]){const result=await request(path,method,value);assert.equal(result.status,200,JSON.stringify(result.data));}
    const settings={...readSettings(app.db),merchantDispatchPolicy:approvedDispatchPolicy([aid],new Date(Date.now()-3600000).toISOString())};app.db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify(settings));
  }
  const remoteConversation=()=>app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid)?.conversation_id;
  const ingest=value=>{app.wechat.ingest(aid,{ToUserName:'gh_synthetic_preservation',FromUserName:'synthetic-preservation-buyer',CreateTime:Math.floor(Date.now()/1000),MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:'synthetic-preservation-in-'+(++serial),...(typeof value==='string'?{msg_type:'text',text:{content:value}}:value)});return remoteConversation();};
  const generateRemote=async question=>{
    const cid=ingest({msg_type:'product_share',product_share:{product_id:pid}});
    app.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run('synthetic-known-'+(++serial),cid,'assistant','您想了解这款哪方面？',JSON.stringify({action:'clarify',mode:'rule'}),now());
    ingest(question);await app.wechat.generate(cid);await app.wechat.sync();
    const row=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid);assert.ok(row);return {...row,meta:JSON.parse(row.meta)};
  };
  return {...app,aid,request,models,requests,sent,createConversation,fixed,makeOwner,rule,generateRemote};
}

test('enabled semantic reception preserves exact fixed text, exact QA and trained handoff before any model call',async t=>{
  const f=await fixture(t);await f.makeOwner();
  const qa=await f.rule({type:'qa',title:'审核收纳示范',question:'这件衣服如何收纳？',answer:'平铺折叠后保存在干燥处。'});
  await f.rule({type:'handoff',title:'批发定制约定',content:'批发定制请人工核实。',keywords:['批发定制']});
  const text='  店主保存的原文\n保持这行。  ';f.fixed('preserved-fixed',['店主收纳原文'],text);f.fixed('handoff-conflict',['想做批发定制'],'这条不能越过训练约定。');
  f.createConversation('人工已接管',{mode:'human'});
  const before=snapshots(f.db);
  for(const [question,expected]of [['店主收纳原文','fixed'],[qa.question,'training-qa'],['想做批发定制','training-rule']]){
    const cid=f.createConversation(question),result=await f.request('/conversations/'+cid+'/preview','POST',{});assert.equal(result.status,200);assert.equal(result.data.mode,expected);assert.equal(result.data.semanticReception,undefined);
    if(expected==='fixed'){assert.equal(result.data.reply,text);assert.equal(result.data.model,null);assert.equal(result.data.usage,null);}
    if(expected==='training-qa')assert.equal(result.data.reply,qa.answer);
    if(expected==='training-rule'){assert.equal(result.data.action,'handoff');assert.equal(result.data.handoffBlocking,true);}
  }
  assert.deepEqual(f.models,[]);assert.deepEqual(snapshots(f.db),before);
});

test('enabled semantic reception preserves explicit and pending manual waits and human ownership without model calls or configuration writes',async t=>{
  const f=await fixture(t);f.fixed('must-stay-behind-manual',['我要人工客服','我要开发票','帮我退款','店主收纳原文'],'不会自动越过人工。');
  const human=f.createConversation('店主收纳原文',{mode:'human'}),beforeHuman=JSON.stringify(f.db.prepare('SELECT * FROM messages WHERE conversation_id=?').all(human));
  const before=snapshots(f.db),humanResult=await f.request('/conversations/'+human+'/preview','POST',{});assert.equal(humanResult.status,409);
  for(const question of ['我要人工客服','我要开发票','帮我退款']){const cid=f.createConversation(question),result=await f.request('/conversations/'+cid+'/preview','POST',{});assert.equal(result.status,200);assert.equal(result.data.action,'handoff');assert.equal(result.data.handoffBlocking,true);}
  const pending=f.createConversation('店主收纳原文',{history:[{role:'buyer',body:'我要人工客服'},{role:'assistant',body:'等候人工处理。',meta:{action:'handoff',handoffCategory:'manual',handoffBlocking:true}}]});
  const result=await f.request('/conversations/'+pending+'/preview','POST',{});assert.equal(result.status,200);assert.equal(result.data.action,'handoff');assert.equal(result.data.handoffCategory,'manual');assert.equal(result.data.handoffBlocking,true);assert.equal(result.data.fixedReplyId,undefined);
  assert.deepEqual(f.models,[]);assert.deepEqual(snapshots(f.db),before);assert.equal(JSON.stringify(f.db.prepare('SELECT * FROM messages WHERE conversation_id=?').all(human)),beforeHuman);
});

test('enabled semantic stock understanding queries the actual selected warehouse SKU instead of borrowing positive online or other-size quantities',async t=>{
  const f=await fixture(t,{platform:true}),before=snapshots(f.db),reply=await f.generateRemote('米灰M这号还能拿到几件不？');
  assert.equal(reply.meta.mode,'product-stock',reply.body);assert.equal(reply.meta.delivery,'sent');assert.equal(reply.meta.semanticReception.task,'product-stock');assert.equal(reply.meta.semanticReception.resultUsed,true);
  assert.equal(reply.meta.kuaimaiInventory.status,'verified');assert.deepEqual(reply.meta.kuaimaiInventory.matchingSkuIds,[nativeM]);assert.equal(reply.meta.kuaimaiInventory.items[0].availableStock,0);assert.match(reply.body,/暂无现货|没有现货/);assert.doesNotMatch(reply.body,/9959|7件|明天发/);
  const stock=f.requests.findLast(request=>request.body?.path==='/item/stock/queryList');assert.equal(stock.body.queryParams.skuOuterId,codeM);assert.equal(stock.body.queryParams.warehouseIds,'10');
  assert.ok(f.requests.some(request=>request.path==='/channels/ec/product/stock/batchget'));assert.equal(f.models.length,2);assert.ok(f.models[1].messages.some(message=>message.role==='tool'));assert.deepEqual(snapshots(f.db),before);
});

test('enabled semantic dispatch understanding retains the approved 15-to-10-day merchant policy and exact current SKU warehouse evidence',async t=>{
  const f=await fixture(t,{platform:true,dispatch:true}),before=snapshots(f.db),reply=await f.generateRemote('米灰M那份大约几时能够寄走呀？');
  assert.equal(reply.meta.mode,'product-stock',reply.body);assert.equal(reply.meta.delivery,'sent');assert.equal(reply.meta.semanticReception.task,'product-dispatch');assert.equal(reply.meta.semanticReception.resultUsed,true);
  assert.equal(reply.meta.productStock.inquiry,'dispatch');assert.deepEqual(reply.meta.productStock.matchingSkuIds,[nativeM]);assert.equal(reply.meta.kuaimaiInventory.items[0].availableStock,0);
  assert.equal(reply.meta.merchantDispatchPolicy.configuredDays,15);assert.deepEqual(reply.meta.merchantDispatchPolicy.estimateDays,[10,10]);assert.match(reply.body,/10天左右/);assert.doesNotMatch(reply.body,/15天|保证|已发货|明天/);
  assert.ok(reply.meta.sources.some(source=>source.source==='merchant-approved-dispatch-policy'&&source.accountId===f.aid));assert.ok(reply.meta.sources.some(source=>source.source==='kuaimai-warehouse-stock'&&source.matchingSkuIds[0]===nativeM));assert.equal(f.models.length,2);assert.deepEqual(snapshots(f.db),before);
});

test('a misplanned recommendation retains actual-problem or uncertain semantic interpretation instead of inventing a new purchase goal',async t=>{
  for(const interpretation of ['actual-store-problem','ambiguous',null]){
    const f=await fixture(t,{recommendation:true,interpretation}),question='才从你家拿到的衣服领边都散了，你看看咋回事',cid=f.createConversation(question),before=snapshots(f.db);
    const result=await f.request('/conversations/'+cid+'/preview','POST',{});assert.equal(result.status,200);assert.equal(result.data.mode,'shopping-task-clarification');assert.equal(result.data.action,'clarify');
    if(interpretation==='actual-store-problem'){assert.equal(result.data.clarification.kind,'store-problem');assert.match(result.data.reply,/本店.*问题/);}
    else assert.equal(result.data.clarification.stage,'task-confirmation');
    assert.doesNotMatch(result.data.reply,/您要找的是外套|偏好的颜色或款式图|商品链接/);assert.equal(result.data.productCard,undefined);assert.equal(result.data.productCards,undefined);assert.equal(f.models.length,3);assert.deepEqual(snapshots(f.db),before);
  }
});
