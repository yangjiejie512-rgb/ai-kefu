import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';
import {now} from '../server/store.mjs';
import {pendingHandoffs} from '../src/handoff-state.mjs';

const orderId='3700000000000000001', secondOrderId='3700000000000000002';
const buyerId='synthetic-ai-logistics-buyer';
const originalQuestion='我的快递下单都10天了，怎么还没到呢';

function incoming(body,msgId,extra={}){
  return {ToUserName:'gh_synthetic_logistics_shop',FromUserName:buyerId,CreateTime:Math.floor(Date.now()/1000),
    MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_type:'text',msg_id:msgId,text:{content:body},...extra};
}

// Every platform and model request is intercepted. Only the local HTTP server
// receives real fetches; no shop, buyer, or production data is accessed.
async function fixture(t){
  let secrets={};
  const calls=[],sent=[],state={candidateIds:[orderId],modelCalls:0};
  const created=Math.floor(Date.now()/1000)-10*86400;
  state.order={order_id:orderId,openid:buyerId,status:20,create_time:created,
    order_detail:{product_infos:[{product_id:'20001',sku_id:'30001',title:'合成物流测试外套',sku_cnt:1}],
      pay_info:{pay_time:created+60},delivery_info:{deliver_method:0,delivery_product_info:[],
        address_info:{user_name:'PRIVATE-RECEIVER',tel_number:'PRIVATE-PHONE',detail_info:'PRIVATE-ADDRESS'}},
      ext_info:{merchant_notes:'PRIVATE-MERCHANT-NOTES'}}};
  const app=createApp({dbPath:':memory:',apiKey:'synthetic-ai-logistics-model',wechatDebounceMs:100000,
    channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},
    fetchImpl:async(url,options={})=>{
      const parsed=new URL(url),path=parsed.pathname,payload=options.body?JSON.parse(options.body):null;
      calls.push({path,payload:structuredClone(payload)});
      if(path==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-ai-logistics-token',expires_in:7200});
      if(path==='/relay/pull')return Response.json({items:[],verifiedAt:now()});
      if(path==='/relay/ack')return Response.json({ok:true});
      if(path==='/channels/ec/product/list/get')return Response.json({errcode:0,product_ids:[],next_key:'',total_num:0});
      if(path==='/channels/ec/order/list/get'){
        await state.onList?.(payload);
        return Response.json(state.listResponse??{errcode:0,order_id_list:state.candidateIds,has_more:false,next_key:''});
      }
      if(path==='/channels/ec/order/get'){
        const order=payload.order_id===state.order.order_id?state.order:state.orders?.[payload.order_id];
        assert.ok(order,'Only explicitly supplied synthetic owned-order fixtures may be read');
        await state.onOrderRead?.(payload.order_id);
        return Response.json({errcode:0,order:structuredClone(order)});
      }
      if(path==='/channels/ec/logistics/ewaybill/biz/order/get'){
        assert.equal(payload.ewaybill_order_id,'4400000000000000001');
        return Response.json({errcode:0,order_info:{ewaybill_order_id:payload.ewaybill_order_id,
          waybill_id:'ZTO-SYNTHETIC-AI-001',delivery_id:'ZTO',ec_order_list:[{ec_order_id:state.order.order_id}],
          sender:{mobile:'PRIVATE-SENDER'},receiver:{mobile:'PRIVATE-PHONE',address:'PRIVATE-ADDRESS'},
          path_info:[{status:1,update_time:created+3600,desc:'快递已揽收'},
            {status:2,update_time:created+7200,desc:'快件到达合成测试分拨中心'}]}});
      }
      if(path==='/channels/ec/commkf/sendmsg'){
        sent.push(structuredClone(payload));return Response.json({errcode:0,msg_id:'synthetic-logistics-sent-'+sent.length});
      }
      if(parsed.hostname==='dashscope.aliyuncs.com'){
        state.modelCalls++;
        return Response.json({choices:[{message:{content:JSON.stringify({action:'handoff',reply:'模型不应处理本测试的物流查询',sourceIds:[]})}}]});
      }
      assert.fail('Unexpected external request in isolated logistics integration: '+parsed.hostname+path);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const origin='http://127.0.0.1:'+app.server.address().port;
  async function request(path,method='GET',body){
    const response=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},
      ...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:response.status,data:await response.json()};
  }
  const account=await request('/accounts','POST',{platform:'wechat',name:'合成AI物流隔离店'});
  assert.equal(account.status,201);const aid=account.data.id;
  assert.equal((await request('/wechat/'+aid+'/setup','POST',{})).status,200);
  assert.equal((await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticAILogisticsSecret2026',relayUrl:'https://callback.example.com'})).status,200);
  assert.equal((await request('/wechat/'+aid+'/check','POST',{})).status,200);
  assert.equal((await request('/wechat/'+aid+'/enabled','POST',{enabled:true})).status,200);
  const cid=()=>app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=? AND open_id=?').get(aid,buyerId)?.conversation_id;
  const ingest=(body,msgId,extra)=>app.wechat.ingest(aid,incoming(body,msgId,extra));
  const latest=()=>{
    const message=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid());
    return message?{...message,meta:JSON.parse(message.meta)}:null;
  };
  const generate=async()=>{await app.wechat.generate(cid());await app.wechat.sync();return latest();};
  const addTrace=()=>{
    state.order.status=30;
    state.order.order_detail.delivery_info.delivery_product_info=[{waybill_id:'ZTO-SYNTHETIC-AI-001',delivery_id:'ZTO',delivery_name:'中通快递',delivery_time:created+1800,
      product_infos:[{product_id:'20001',sku_id:'30001',product_cnt:1}]}];
    app.db.prepare("INSERT INTO wechat_callbacks(account_id,fingerprint,payload,status,received_at) VALUES (?,?,?,'processed',?)")
      .run(aid,'synthetic-ai-logistics-path',JSON.stringify({MsgType:'event',Event:'ewaybill_push_path',
        waybill_info:{ewaybill_order_id:'4400000000000000001',waybill_id:'ZTO-SYNTHETIC-AI-001',update_time:created+3600,status:1,desc:'快递已揽收'}}),now());
  };
  const bootstrap=async()=>(await request('/bootstrap')).data;
  const addSecondOrder=()=>{
    const order=structuredClone(state.order);order.order_id=secondOrderId;order.create_time=created-86400;
    order.order_detail.product_infos=[{product_id:'20002',sku_id:'30002',title:'04325合成测试休闲裤',sku_cnt:1,
      sku_attrs:[{attr_key:'颜色分类',attr_value:'黑色'},{attr_key:'尺码',attr_value:'L'}]}];
    state.orders={...state.orders,[secondOrderId]:order};return order;
  };
  return {...app,aid,state,calls,sent,request,cid,ingest,latest,generate,addTrace,bootstrap,addSecondOrder};
}

function assertNoModelOrPrivateData(f,message){
  assert.equal(f.state.modelCalls,0);
  assert.equal(JSON.stringify(message).includes('PRIVATE-'),false);
  assert.equal(JSON.stringify(message).includes(buyerId),false);
  assert.deepEqual(message.meta.attachments,[]);
}

test('an unbound ten-day delivery query discovers only this buyer and answers the verified pending-shipment order',async t=>{
  const f=await fixture(t);f.ingest(originalQuestion,'unique-order-query');
  const answer=await f.generate();
  assert.equal(answer.meta.action,'answer');assert.equal(answer.meta.mode,'ai-logistics');
  assert.equal(answer.meta.delivery,'sent');assert.match(answer.body,/待发货|尚未发货|还未发货/);
  assert.doesNotMatch(answer.body,/已揽收|运输中|已签收|已发货|明天|因为缺货|仓库繁忙/);
  assert.equal(answer.meta.logistics.orderId,orderId);
  assert.equal(answer.meta.sources[0].source,'wechat-order-logistics');
  assert.equal(answer.meta.sources[0].accountId,f.aid);
  const list=f.calls.filter(call=>call.path==='/channels/ec/order/list/get');
  assert.ok(list.length>=4&&list.length<=8);
  for(const call of list){assert.equal(call.payload.openid,buyerId);assert.ok(call.payload.create_time_range.end_time-call.payload.create_time_range.start_time<7*86400);}
  const gets=f.calls.filter(call=>call.path==='/channels/ec/order/get');
  assert.ok(gets.length>=1);assert.ok(gets.every(call=>call.payload.order_id===orderId));
  assert.ok(f.calls.indexOf(gets[0])>f.calls.indexOf(list.at(-1)));
  assert.equal(f.db.prepare("SELECT count(*) n FROM events WHERE kind='handoff'").get().n,0);
  assert.equal(pendingHandoffs(await f.bootstrap()).some(item=>item.id===f.cid()),false);
  assertNoModelOrPrivateData(f,answer);
});

test('multiple buyer orders offer verified summaries and an order_share still resumes with fresh full courier nodes',async t=>{
  const f=await fixture(t);f.addSecondOrder();f.state.candidateIds=[orderId,secondOrderId];
  f.ingest(originalQuestion,'multiple-order-query');
  let answer=await f.generate();
  assert.equal(answer.meta.action,'clarify');assert.equal(answer.meta.clarification.kind,'logistics');
  assert.equal(answer.meta.clarification.stage,'order');assert.doesNotMatch(answer.body,/人工/);
  assert.equal(answer.meta.buyerOrderSelection.accountId,f.aid);
  assert.deepEqual(answer.meta.buyerOrderSelection.orders.map(order=>order.id),[orderId,secondOrderId]);
  assert.match(answer.body,/04325合成测试休闲裤/);assert.match(answer.body,/黑色/);assert.match(answer.body,/第2单|序号/);
  assert.deepEqual(new Set(f.calls.filter(call=>call.path==='/channels/ec/order/get').map(call=>call.payload.order_id)),new Set([orderId,secondOrderId]));
  assert.equal(f.calls.some(call=>call.path==='/channels/ec/logistics/ewaybill/biz/order/get'),false);
  assertNoModelOrPrivateData(f,answer);
  const listCount=f.calls.filter(call=>call.path==='/channels/ec/order/list/get').length;
  f.addTrace();
  f.ingest('','specific-order-card',{msg_type:'order_share',order_share:{order_id:orderId}});
  assert.equal(f.latest().id,answer.id,'receiving a valid order card must schedule generation without inserting a manual wait');
  answer=await f.generate();
  assert.equal(answer.meta.action,'answer');assert.equal(answer.meta.mode,'ai-logistics');
  assert.equal(answer.meta.delivery,'sent');assert.match(answer.body,/待收货/);
  assert.match(answer.body,/运输中/);assert.match(answer.body,/合成测试分拨中心/);
  assert.equal(f.calls.filter(call=>call.path==='/channels/ec/order/list/get').length,listCount);
  assert.equal(f.calls.filter(call=>call.path==='/channels/ec/order/get').at(-1).payload.order_id,orderId);
  assert.deepEqual(f.calls.filter(call=>call.path==='/channels/ec/logistics/ewaybill/biz/order/get').map(call=>call.payload),[{ewaybill_order_id:'4400000000000000001'}]);
  assert.equal(pendingHandoffs(await f.bootstrap()).some(item=>item.id===f.cid()),false);
  assertNoModelOrPrivateData(f,answer);
});

test('an order card for another buyer never exposes its parcel or triggers a trace query',async t=>{
  const f=await fixture(t);f.addTrace();f.state.order.openid='synthetic-other-buyer';
  f.state.order.order_detail.product_infos[0].title='PRIVATE-OTHER-BUYER-PRODUCT';
  f.ingest(originalQuestion,'wrong-buyer-query');
  f.ingest('','wrong-buyer-card',{msg_type:'order_share',order_share:{order_id:orderId}});
  const answer=await f.generate();
  assert.equal(answer.meta.action,'clarify');assert.match(answer.body,/订单卡片|完整订单号/);
  assert.doesNotMatch(answer.body,/运输中|分拨中心|ZTO-SYNTHETIC|待收货/);
  assert.equal(f.calls.filter(call=>call.path==='/channels/ec/order/get').length,1);
  assert.equal(f.calls.some(call=>call.path==='/channels/ec/logistics/ewaybill/biz/order/get'),false);
  assert.deepEqual(answer.meta.sources,[]);assertNoModelOrPrivateData(f,answer);
});

for(const [question,category] of [
  [originalQuestion+'，我要退款','after-sales'],
  [originalQuestion+'，还需要开发票','invoice'],
  [originalQuestion+'，帮我改一下收货地址','after-sales'],
])test('a logistics query combined with '+category+' operations keeps the human workflow: '+question,async t=>{
  const f=await fixture(t);f.ingest(question,'mixed-operation');
  const answer=await f.generate();
  assert.equal(answer.meta.action,'handoff');assert.equal(answer.meta.handoffCategory,category);
  assert.equal(f.calls.some(call=>call.path==='/channels/ec/order/list/get'||call.path==='/channels/ec/order/get'),false);
  assert.equal(f.state.modelCalls,0);
  assert.equal(pendingHandoffs(await f.bootstrap()).find(item=>item.id===f.cid())?.handoffCategory,category);
});

test('a legacy blocking after-sales wait for an ordinary delivery question unlocks a fresh verified query',async t=>{
  const f=await fixture(t);f.ingest(originalQuestion,'legacy-logistics-question');
  const trigger=f.db.prepare("SELECT id FROM messages WHERE conversation_id=? AND role='buyer' ORDER BY rowid DESC LIMIT 1").get(f.cid());
  f.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run('legacy-logistics-wait',f.cid(),'assistant','您好，已为您转接人工，请稍等。',
    JSON.stringify({action:'handoff',handoffCategory:'after-sales',handoffBlocking:true,delivery:'sent',replyTo:trigger.id,sentAt:now(),remote:true}),now());
  f.ingest('再查一下这笔订单的物流','retry-after-upgrade');
  const answer=await f.generate();
  assert.notEqual(answer.id,'legacy-logistics-wait');assert.equal(answer.meta.action,'answer');
  assert.equal(answer.meta.mode,'ai-logistics');assert.match(answer.body,/待发货|尚未发货|还未发货/);
  assert.ok(f.calls.filter(call=>call.path==='/channels/ec/order/get').length>=1);
  assert.equal(pendingHandoffs(await f.bootstrap()).some(item=>item.id===f.cid()),false);
  assertNoModelOrPrivateData(f,answer);
});

test('a buyer can choose the second automatically found order without sending any order card',async t=>{
  const f=await fixture(t);f.addSecondOrder();f.state.candidateIds=[orderId,secondOrderId];
  f.ingest(originalQuestion,'discover-for-ordinal');const choices=await f.generate();
  assert.equal(choices.meta.action,'clarify');assert.equal(choices.meta.clarification.stage,'order');
  assert.equal(choices.meta.buyerOrderSelection.orders[1].id,secondOrderId);
  const before=f.calls.filter(call=>call.path==='/channels/ec/order/get').length;
  f.ingest('第2单','choose-second-discovered-order');const answer=await f.generate();
  assert.equal(answer.meta.action,'answer',answer.body);assert.equal(answer.meta.delivery,'sent');assert.equal(answer.meta.logistics.orderId,secondOrderId);
  const fresh=f.calls.filter(call=>call.path==='/channels/ec/order/get').slice(before);
  assert.ok(fresh.length>=1);assert.ok(fresh.every(call=>call.payload.order_id===secondOrderId));
  assert.equal(f.db.prepare("SELECT count(*) n FROM messages WHERE conversation_id=? AND role='buyer' AND json_extract(meta,'$.msgType')='order_share'").get(f.cid()).n,0);
  assertNoModelOrPrivateData(f,answer);
});

test('a plain request to check my orders uses the current buyer identity without an order card',async t=>{
  const f=await fixture(t);f.ingest('帮我查一下我的订单','plain-automatic-order-query');const answer=await f.generate();
  assert.equal(answer.meta.action,'answer',answer.body);assert.equal(answer.meta.mode,'ai-logistics');assert.equal(answer.meta.logistics.orderId,orderId);
  assert.ok(f.calls.some(call=>call.path==='/channels/ec/order/list/get'&&call.payload.openid===buyerId));
  assert.equal(f.db.prepare("SELECT count(*) n FROM messages WHERE role='buyer' AND json_extract(meta,'$.msgType')='order_share'").get().n,0);
  assertNoModelOrPrivateData(f,answer);
});

test('a bare number after the verified order list selects that order and performs a fresh ownership read',async t=>{
  const f=await fixture(t);f.addSecondOrder();f.state.candidateIds=[orderId,secondOrderId];
  f.ingest(originalQuestion,'discover-for-bare-number');const choices=await f.generate();assert.equal(choices.meta.clarification.stage,'order');
  const before=f.calls.filter(call=>call.path==='/channels/ec/order/get').length;
  f.ingest('2','choose-order-with-number');const answer=await f.generate();
  assert.equal(answer.meta.action,'answer',answer.body);assert.equal(answer.meta.logistics.orderId,secondOrderId);
  const fresh=f.calls.filter(call=>call.path==='/channels/ec/order/get').slice(before);assert.ok(fresh.length>=1);assert.ok(fresh.every(call=>call.payload.order_id===secondOrderId));
  assertNoModelOrPrivateData(f,answer);
});

test('an unknown requested color cannot be ignored to select an existing order with the same size',async t=>{
  const f=await fixture(t);f.addSecondOrder();f.state.candidateIds=[orderId,secondOrderId];
  f.ingest(originalQuestion,'discover-before-unknown-color');await f.generate();
  f.ingest('白色L码那单','unmatched-color-choice');const answer=await f.generate();
  assert.equal(answer.meta.action,'clarify',answer.body);assert.equal(answer.meta.clarification.stage,'order');assert.equal(answer.meta.logistics?.orderId,undefined);
  assertNoModelOrPrivateData(f,answer);
});

test('a buyer color and size can match a verified order whose color label includes a padded-style note',async t=>{
  const f=await fixture(t),second=f.addSecondOrder();f.state.candidateIds=[orderId,secondOrderId];
  second.order_detail.product_infos[0].sku_attrs[0].attr_value='黑色【加绒加厚】';
  f.ingest(originalQuestion,'discover-annotated-color');await f.generate();
  f.ingest('黑色L码那单','select-core-color-and-size');const answer=await f.generate();
  assert.equal(answer.meta.action,'answer',answer.body);assert.equal(answer.meta.logistics.orderId,secondOrderId);
  assert.equal(f.calls.filter(call=>call.path==='/channels/ec/order/get').at(-1).payload.order_id,secondOrderId);
  assertNoModelOrPrivateData(f,answer);
});

test('an explicit style number uniquely narrows discovered buyer orders rather than defaulting to the newest',async t=>{
  const f=await fixture(t);f.addSecondOrder();f.state.candidateIds=[orderId,secondOrderId];
  f.ingest('04325那单快递到哪了','discover-by-style');const answer=await f.generate();
  assert.equal(answer.meta.action,'answer',answer.body);assert.equal(answer.meta.logistics.orderId,secondOrderId);
  assert.equal(f.calls.filter(call=>call.path==='/channels/ec/order/get').at(-1).payload.order_id,secondOrderId);
  assertNoModelOrPrivateData(f,answer);
});

test('a partial failed search does not turn a buyer order lookup into a claim that no order exists',async t=>{
  const f=await fixture(t);f.state.listResponse={errcode:48001,errmsg:'PRIVATE no order permission'};
  f.ingest(originalQuestion,'discovery-unavailable');const answer=await f.generate();
  assert.equal(answer.meta.action,'clarify');assert.equal(answer.meta.clarification.stage,'order');
  assert.equal(answer.meta.buyerOrderSelection.searchComplete,false);assert.equal(answer.meta.buyerOrderSelection.truncated,true);
  assert.match(answer.body,/未.*完整|没.*完整|暂时|暂未/);assert.doesNotMatch(answer.body,/没有订单|未下单|没下单|未找到.*订单|没有找到.*订单|PRIVATE/);
  assert.equal(f.calls.some(call=>call.path==='/channels/ec/order/get'),false);assertNoModelOrPrivateData(f,answer);
});

test('a foreign order returned during discovery is excluded from selectable summaries and logistics facts',async t=>{
  const f=await fixture(t),foreign=f.addSecondOrder();foreign.openid='synthetic-foreign-owner';foreign.order_detail.product_infos[0].title='PRIVATE foreign order product';
  f.state.candidateIds=[orderId,secondOrderId];f.ingest(originalQuestion,'discovery-foreign-result');const answer=await f.generate();
  assert.equal(answer.meta.action,'clarify');assert.equal(answer.meta.buyerOrderSelection.searchComplete,false);
  assert.deepEqual(answer.meta.buyerOrderSelection.orders.map(order=>order.id),[orderId]);
  assert.equal(JSON.stringify(answer).includes(secondOrderId),false);assert.doesNotMatch(JSON.stringify(answer),/PRIVATE|synthetic-foreign-owner/);
  assert.equal(f.calls.some(call=>call.path==='/channels/ec/logistics/ewaybill/biz/order/get'),false);assertNoModelOrPrivateData(f,answer);
});

test('changing the selected order owner after discovery blocks a stale ordinal from exposing its shipment',async t=>{
  const f=await fixture(t),second=f.addSecondOrder();f.state.candidateIds=[orderId,secondOrderId];
  f.ingest(originalQuestion,'discover-before-owner-change');await f.generate();second.openid='synthetic-now-foreign';
  second.order_detail.product_infos[0].title='PRIVATE changed owner product';
  f.ingest('第二单','ordinal-owner-changed');const answer=await f.generate();
  assert.equal(answer.meta.action,'clarify');assert.equal(answer.meta.logistics?.orderId,undefined);
  assert.deepEqual(answer.meta.sources,[]);assert.doesNotMatch(JSON.stringify(answer),/PRIVATE|synthetic-now-foreign/);assertNoModelOrPrivateData(f,answer);
});

test('a list request finishing after human takeover cannot append or send an automatic order list',async t=>{
  const f=await fixture(t);let reached,release;const arrived=new Promise(resolve=>{reached=resolve;});
  f.state.onList=()=>{reached();return new Promise(resolve=>{release=resolve;});};
  f.ingest(originalQuestion,'discovery-takeover');const pending=f.generate();await arrived;
  try{
    assert.equal((await f.request('/conversations/'+f.cid()+'/takeover','POST',{mode:'human'})).status,200);
    release();await pending;
    assert.equal(f.sent.length,0);assert.equal(f.db.prepare("SELECT count(*) n FROM messages WHERE conversation_id=? AND role='assistant'").get(f.cid()).n,0);
    assert.equal(f.calls.some(call=>call.path==='/channels/ec/order/get'),false);
  }finally{release?.();await pending;}
});

test('disabling the shop while discovered details are loading prevents an automatic reply',async t=>{
  const f=await fixture(t);let reached,release;const arrived=new Promise(resolve=>{reached=resolve;});let held=false;
  f.state.onOrderRead=()=>{if(held)return;held=true;reached();return new Promise(resolve=>{release=resolve;});};
  f.ingest(originalQuestion,'discovery-shop-disabled');const pending=f.generate();await arrived;
  try{
    assert.equal((await f.request('/wechat/'+f.aid+'/enabled','POST',{enabled:false})).status,200);
    release();await pending;
    assert.equal(f.sent.length,0);assert.equal(f.db.prepare("SELECT count(*) n FROM messages WHERE conversation_id=? AND role='assistant'").get(f.cid()).n,0);
  }finally{release?.();await pending;}
});

test('a human takeover and return to AI ends an old automatic order choice before a bare ordinal',async t=>{
  const f=await fixture(t);f.addSecondOrder();f.state.candidateIds=[orderId,secondOrderId];
  f.ingest(originalQuestion,'discovery-before-handoff');await f.generate();
  assert.equal((await f.request('/conversations/'+f.cid()+'/takeover','POST',{mode:'human'})).status,200);
  assert.equal((await f.request('/conversations/'+f.cid()+'/takeover','POST',{mode:'ai'})).status,200);
  const before=f.calls.filter(call=>call.path==='/channels/ec/order/get').length;
  f.ingest('第二单','stale-ordinal-after-handoff');const answer=await f.generate();
  assert.equal(f.calls.filter(call=>call.path==='/channels/ec/order/get').length,before);
  assert.notEqual(answer?.meta.logistics?.orderId,secondOrderId);
});
