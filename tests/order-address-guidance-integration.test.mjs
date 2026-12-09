import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {now} from '../server/store.mjs';
import {orderLogisticsFixture} from './helpers/order-logistics-http-fixture.mjs';
import {createAIOrderAddress} from '../server/ai-order-address.mjs';

// Reuse isolated shop/auth sessions and a deny-by-default upstream fixture.
// In particular, address updates, address-application accepts, ERP writes and
// sensitive-info decrypts are not part of its allowed platform requests.
async function fixture(t){
  const f=await orderLogisticsFixture({enableOrderAddressGuidance:true});t.after(()=>f.close());
  f.db.prepare('UPDATE wechat_connections SET enabled=1,credential_ok=1,relay_ok=1 WHERE account_id=?').run(f.aid);
  f.order.status=20;
  f.order.order_detail.delivery_info.delivery_product_info=[];
  f.order.order_detail.delivery_info.ship_done_time=0;
  const messages=()=>f.db.prepare('SELECT * FROM messages WHERE conversation_id=? ORDER BY rowid').all(f.cid).map(row=>({...row,meta:JSON.parse(row.meta)}));
  const add=(role,body,meta={})=>{
    const id=randomUUID();f.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run(id,f.cid,role,body,JSON.stringify(meta),now());return id;
  };
  const ingest=body=>{
    const id=randomUUID();
    f.wechat.ingest(f.aid,{ToUserName:'gh_synthetic_shop',FromUserName:'synthetic-logistics-buyer',CreateTime:Math.floor(Date.now()/1000),MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:id,msg_type:'text',text:{content:body}});
    return id;
  };
  const latest=()=>messages().findLast(row=>row.role==='assistant');
  const assertReadOnly=()=>{
    assert.deepEqual(f.writes,[]);
    assert.equal(f.calls.some(call=>/address\/(?:update|modify)|addressmodify|sensitiveinfo|merchantnotes\/update|forward/.test(call.path)),false);
    for(const row of messages().filter(row=>row.role==='assistant')){
      const value=JSON.stringify(row);
      for(const secret of ['PRIVATE-','synthetic-logistics-token','synthetic-logistics-buyer'])assert.equal(value.includes(secret),false);
    }
  };
  return {...f,messages,add,ingest,latest,assertReadOnly};
}

test('scoped conversation HTTP preview requests an order without decrypting masked text or claiming a completed change',async t=>{
  const f=await fixture(t),cid=randomUUID();
  // A local preview conversation has a shop scope but no real remote buyer.
  // Real remote conversations retain their existing automatic-reception guard.
  f.db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run(cid,'合成地址预览',null,'seat-presale','ai',0,now());
  f.db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run(cid,f.aid);
  f.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run(randomUUID(),cid,'buyer','买家发的地址和手机号都是星号看不到，怎么修改地址？','{}',now());
  const result=await f.request('/conversations/'+cid+'/preview','POST',{},f.ownerCookie);
  assert.equal(result.status,200);assert.equal(result.data.mode,'ai-order-address');
  assert.equal(result.data.orderAddress.writeEnabled,false);
  assert.match(result.data.reply,/订单|修改地址/);
  assert.doesNotMatch(result.data.reply,/已经?修改成功|已经?改好了|已为您修改|PRIVATE-/);
  f.assertReadOnly();
});

test('an unscoped standalone HTTP preview cannot borrow a real conversation or query buyer orders',async t=>{
  const f=await fixture(t),result=await f.request('/preview','POST',{question:'帮我修改一下收货地址',accountId:f.aid,conversationId:f.cid},f.ownerCookie);
  assert.equal(result.status,200);assert.notEqual(result.data.mode,'ai-order-address');
  assert.equal(f.calls.some(call=>call.path==='/channels/ec/order/get'),false);f.assertReadOnly();
});

test('native address requests reach scoped read-only guidance rather than the old immediate handoff branch',async t=>{
  const f=await fixture(t);f.ingest('帮我修改一下收货地址');
  assert.equal(f.latest(),undefined,'ingest must allow the eligible read-only flow to generate');
  await f.wechat.generate(f.cid);
  const reply=f.latest();assert.ok(reply);assert.equal(reply.meta.mode,'ai-order-address');
  assert.equal(reply.meta.orderAddress.writeEnabled,false);assert.notEqual(reply.meta.action,'handoff');
  assert.match(reply.body,/订单|修改地址/);assert.doesNotMatch(reply.body,/已为您修改|已经?改好了/);
  assert.ok(f.calls.some(call=>call.path==='/channels/ec/order/get'));
  assert.equal(f.db.prepare('SELECT mode FROM conversations WHERE id=?').get(f.cid).mode,'ai');
  f.assertReadOnly();
});

test('an order with a waybill but no verified collection retains manual review without attempting an address write',async t=>{
  const f=await fixture(t);f.order.status=30;
  f.order.order_detail.delivery_info.ship_done_time=1795650600;
  f.order.order_detail.delivery_info.delivery_product_info=[{waybill_id:'ZTO-SYNTHETIC-001',delivery_id:'ZTO',delivery_time:1795650600,product_infos:[{product_id:'20001',sku_id:'30001',product_cnt:2}]}];
  f.ingest('这单想改一下收货地址');await f.wechat.generate(f.cid);
  const reply=f.latest();assert.equal(reply.meta.mode,'ai-order-address');
  assert.equal(reply.meta.action,'handoff');assert.match(reply.body,/人工|核实/);
  assert.equal(reply.meta.orderAddress.state,'fulfilment-unconfirmed');assert.equal(reply.meta.orderAddress.writeEnabled,false);
  assert.doesNotMatch(reply.body,/已为您修改|已经?改好了|保证.*改/);f.assertReadOnly();
});

test('courier contact advice uses a verified collected parcel and never guarantees rerouting',async t=>{
  const f=await fixture(t);f.order.status=30;
  f.order.order_detail.delivery_info.ship_done_time=1795650600;
  f.order.order_detail.delivery_info.delivery_product_info=[{waybill_id:'ZTO-SYNTHETIC-001',delivery_id:'ZTO',delivery_time:1795650600,product_infos:[{product_id:'20001',sku_id:'30001',product_cnt:2}]}];
  f.addCallback({Event:'ewaybill_push_path',waybill_info:{ewaybill_order_id:'50001',waybill_id:'ZTO-SYNTHETIC-001',update_time:1795651200,status:1,desc:'快递已揽收'}});
  f.ingest('这单想改一下收货地址');await f.wechat.generate(f.cid);
  const reply=f.latest();assert.equal(reply.meta.mode,'ai-order-address');
  assert.equal(reply.meta.orderAddress.state,'collected');assert.match(reply.body,/联系快递|联系.*快递/);
  assert.match(reply.body,/核实|不能保证|不能.*保证|是否可改/);assert.notEqual(reply.meta.action,'handoff');
  assert.ok(f.calls.some(call=>call.path==='/channels/ec/logistics/ewaybill/biz/order/get'));f.assertReadOnly();
});

test('foreign buyer orders cannot provide address or parcel guidance in the current conversation',async t=>{
  const f=await fixture(t);f.order.openid='another-synthetic-buyer';
  f.ingest('帮我修改一下收货地址');await f.wechat.generate(f.cid);
  const reply=f.latest();assert.equal(reply.meta.mode,'ai-order-address');assert.equal(reply.meta.action,'clarify');
  assert.match(reply.body,/订单卡片|订单号/);assert.doesNotMatch(reply.body,/目前显示还未发货|已被快递接收|PRIVATE-/);
  assert.equal(f.calls.some(call=>call.path==='/channels/ec/logistics/ewaybill/biz/order/get'),false);f.assertReadOnly();
});

test('manual mode and disabled seats never generate an address answer or query',async t=>{
  for(const state of ['human','disabled']){
    const f=await fixture(t);
    if(state==='human')f.db.prepare("UPDATE conversations SET mode='human',version=version+1 WHERE id=?").run(f.cid);
    else f.db.prepare('UPDATE seats SET enabled=0 WHERE id=(SELECT seat_id FROM conversations WHERE id=?)').run(f.cid);
    f.ingest('帮我修改一下收货地址');await f.wechat.generate(f.cid);
    assert.equal(f.messages().some(row=>row.role==='assistant'&&row.meta.mode==='ai-order-address'),false);
    assert.equal(f.calls.some(call=>call.path==='/channels/ec/order/get'),false);f.assertReadOnly();
  }
});

test('explicit human requests and mixed refund operations keep their immediate manual gate',async t=>{
  for(const question of ['帮我修改地址，转人工','帮我修改地址，另外把这单退款','修改一下地址，取消订单']){
    const f=await fixture(t);f.ingest(question);await f.wechat.generate(f.cid);
    const reply=f.latest();assert.equal(reply.meta.action,'handoff',question);assert.equal(reply.meta.handoffBlocking,true);
    assert.notEqual(reply.meta.mode,'ai-order-address');assert.equal(f.calls.some(call=>call.path==='/channels/ec/order/get'),false);f.assertReadOnly();
  }
});

test('a required historical manual wait and an approved-rule wait are not cleared by address guidance',async t=>{
  for(const rule of [false,true]){
    const f=await fixture(t),trigger=f.add('buyer',rule?'我要退款':'转人工');
    f.add('assistant','等待人工核实',{action:'handoff',handoffCategory:rule?'after-sales':'manual',handoffBlocking:true,replyTo:trigger,...(rule?{trainingRuleId:'synthetic-approved-handoff'}:{})});
    f.ingest('帮我修改一下收货地址');await f.wechat.generate(f.cid);
    const reply=f.latest();assert.equal(reply.meta.action,'handoff');assert.notEqual(reply.meta.mode,'ai-order-address');
    assert.equal(f.calls.some(call=>call.path==='/channels/ec/order/get'),false);f.assertReadOnly();
  }
});

test('saved fixed answers retain priority over the address guidance helper',async t=>{
  const f=await fixture(t),question='地址和手机号都显示星号看不到';
  f.db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run('synthetic-address-fixed',JSON.stringify([question]),'这是店主确认过的原固定回答。','exact',1,now(),now());
  const result=await f.request('/preview','POST',{question,accountId:f.aid},f.ownerCookie);
  assert.equal(result.status,200);assert.notEqual(result.data.mode,'ai-order-address');
  assert.equal(result.data.reply,'这是店主确认过的原固定回答。');
  assert.equal(f.calls.some(call=>call.path==='/channels/ec/order/get'),false);f.assertReadOnly();
});

test('approved training handoff remains authoritative for an address question',async t=>{
  const f=await fixture(t),question='地址和手机号都显示星号看不到';
  f.db.prepare(`INSERT INTO training_coach_rules(id,type,title,content,keywords,question,answer,account_id,product_id,status,version,created_by,reviewed_by,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run('synthetic-address-handoff','handoff','敏感信息人工核实','由人工核实',JSON.stringify(['星号看不到']),'','',f.aid,null,'approved',1,f.ownerActor.id,f.ownerActor.id,now(),now());
  const result=await f.request('/preview','POST',{question,accountId:f.aid},f.ownerCookie);
  assert.equal(result.status,200);assert.equal(result.data.action,'handoff');assert.notEqual(result.data.mode,'ai-order-address');
  assert.equal(result.data.trainingRuleId,'synthetic-address-handoff');f.assertReadOnly();
});

test('approved training answers and fixed-answer conflicts retain their original routing priority',async t=>{
  const question='地址和手机号都显示星号看不到';
  for(const kind of ['training-answer','fixed-conflict']){
    const f=await fixture(t);
    if(kind==='training-answer'){
      const answer='店主审核的地址信息说明，请在订单页提交申请。';
      f.db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run('synthetic-address-knowledge',null,'地址信息说明',answer,'店铺政策','approved',now(),now());
      f.db.prepare(`INSERT INTO training_coach_rules(id,type,title,content,keywords,question,answer,account_id,product_id,status,version,knowledge_id,created_by,reviewed_by,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run('synthetic-address-answer','qa','地址信息说明',answer,'[]',question,answer,f.aid,null,'approved',1,'synthetic-address-knowledge',f.ownerActor.id,f.ownerActor.id,now(),now());
      const result=await f.request('/preview','POST',{question,accountId:f.aid},f.ownerCookie);
      assert.equal(result.status,200);assert.notEqual(result.data.mode,'ai-order-address');assert.equal(result.data.reply,answer);
    }else{
      for(const id of ['a','b'])f.db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run('synthetic-address-conflict-'+id,JSON.stringify([question]),'不同的已启用回答'+id,'exact',1,now(),now());
      const result=await f.request('/preview','POST',{question,accountId:f.aid},f.ownerCookie);
      assert.equal(result.status,200);assert.equal(result.data.action,'handoff');assert.notEqual(result.data.mode,'ai-order-address');
    }
    assert.equal(f.calls.some(call=>call.path==='/channels/ec/order/get'),false);f.assertReadOnly();
  }
});

test('manual takeover during the order read invalidates the pending address answer',async t=>{
  const f=await fixture(t);f.state.onOrderRead=()=>f.db.prepare("UPDATE conversations SET mode='human',version=version+1 WHERE id=?").run(f.cid);
  f.ingest('帮我修改一下收货地址');await f.wechat.generate(f.cid);
  assert.ok(f.calls.some(call=>call.path==='/channels/ec/order/get'));
  assert.equal(f.messages().some(row=>row.role==='assistant'&&row.meta.mode==='ai-order-address'),false);
  assert.equal(f.db.prepare("SELECT count(*) n FROM wechat_outbox WHERE conversation_id=? AND kind='ai' AND status='queued'").get(f.cid).n,0);
  assert.equal(f.db.prepare('SELECT mode FROM conversations WHERE id=?').get(f.cid).mode,'human');f.assertReadOnly();
});

function boundaryFixture(){
  const clock=()=>Date.parse('2026-12-03T08:00:00Z'),checkedAt=new Date(clock()).toISOString();
  const accountId='isolated-address-shop',conversationId='isolated-address-conversation',buyer={account_id:accountId,open_id:'isolated-address-buyer'};
  const oldId='3700000000000000001',newId='3700000000000000002',calls=[];
  const data={order:{id:oldId,status:20,shippingState:'unshipped',shipDoneAt:null,deliveryMethod:0},packages:[],discovery:[{id:oldId,status:20,statusLabel:'待发货',products:[]}]};
  const api=createAIOrderAddress({clock,getBuyer:()=>buyer,logistics:{
    lookupForBuyer:async(cid,input)=>{calls.push(['lookup',cid,input]);return {accountId,checkedAt,order:{...data.order,id:input.orderId},packages:structuredClone(data.packages)};},
    discoverForBuyer:async(cid,input)=>{calls.push(['discover',cid,input]);return {accountId,checkedAt,orders:structuredClone(data.discovery),lookbackDays:28,searchComplete:true,truncated:false};},
  }});
  const run=(question,history=[])=>api.prepare({question,history,currentMessages:[{id:'current-synthetic-buyer',role:'buyer',body:question,meta:{remote:true,msgType:'text'}}],accountId,conversationId});
  const card={role:'buyer',body:'订单卡片',meta:{remote:true,msgType:'order_share',orderCard:{id:oldId}}};
  return {api,run,calls,data,card,oldId,newId,accountId,conversationId,clock,checkedAt,buyer};
}

test('a buyer who explicitly has not ordered cannot trigger reads of an older order while asking about future address changes',async()=>{
  const f=boundaryFixture();await f.run('我还没下单，先问一下以后想改地址怎么办？',[f.card]);
  assert.deepEqual(f.calls,[],'a prospective question is not authority to select an old purchase');
});

test('a rejected old order cannot become an automatic single-candidate choice for a different newly placed order',async()=>{
  for(const question of ['不是上面那单，是刚拍的那笔，我要改地址','另一个新订单想改地址，不是之前这单']){
    const f=boundaryFixture(),result=await f.run(question,[f.card]);
    assert.equal(f.calls.some(([kind])=>kind==='lookup'),false,question);
    assert.ok(result===null||result.action==='clarify',question);
  }
});

test('an expired displayed order ordinal cannot silently select a different freshly discovered first order',async()=>{
  const f=boundaryFixture();f.data.discovery=[{id:f.newId,status:20,statusLabel:'待发货',products:[]}];
  const expired=new Date(f.clock()-360000).toISOString();
  const prompt={role:'assistant',body:'请选择第1单或第2单',meta:{mode:'ai-order-address',action:'clarify',orderAddressSelection:{accountId:f.accountId,conversationId:f.conversationId,buyerScopeHash:createHash('sha256').update(f.buyer.account_id+'\0'+f.buyer.open_id).digest('hex'),checkedAt:expired,searchComplete:true,truncated:false,orders:[{id:f.oldId,products:[]},{id:f.newId,products:[]}]}}};
  const result=await f.run('第2单',[prompt]);
  assert.equal(f.calls.some(([kind])=>kind==='lookup'),false);
  assert.ok(result===null||result.action==='clarify');
});

test('terminal or virtual orders do not become current courier rerouting advice because an older trace says in transit',async()=>{
  for(const order of [{status:100,shippingState:'completed',deliveryMethod:0},{status:250,shippingState:'cancelled',deliveryMethod:0},{status:20,shippingState:'virtual',deliveryMethod:1}]){
    const f=boundaryFixture();Object.assign(f.data.order,order);
    f.data.packages=[{waybillId:'SYNTHETIC-OLD-WAYBILL',deliveryName:'合成快递',trace:{available:true,status:2,updatedAt:'2026-11-01T00:00:00Z',events:[{status:2,time:'2026-11-01T00:00:00Z',description:'历史运输中'}]}}];
    const result=await f.run('帮我改一下收货地址',[f.card]);
    assert.notEqual(result?.orderAddress?.state,'collected',JSON.stringify(order));
    assert.notEqual(result?.action,'answer',JSON.stringify(order));
    assert.equal(result?.orderAddress?.writeEnabled,false);
  }
});

test('raw replacement addresses and phone numbers never enter the result metadata or factual evidence',async()=>{
  const f=boundaryFixture(),sensitive='合成测试省合成测试市 PRIVATE-NEW-ADDRESS 13900001234';
  const result=await f.run('帮我改地址，新地址：'+sensitive,[f.card]);
  const output=JSON.stringify(result);
  for(const value of ['PRIVATE-NEW-ADDRESS','13900001234','合成测试省合成测试市'])assert.equal(output.includes(value),false);
  assert.equal(result.orderAddress.writeEnabled,false);
});
