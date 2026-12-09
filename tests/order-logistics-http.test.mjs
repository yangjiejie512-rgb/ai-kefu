import test from 'node:test';
import assert from 'node:assert/strict';
import {orderLogisticsFixture} from './helpers/order-logistics-http-fixture.mjs';
import {supportRouteAllowed} from '../server/access.mjs';
import {readFileSync} from 'node:fs';

test('logistics HTTP lookup permits offline shop staff to read an AI conversation without takeover, reassignment or buyer sends',async t=>{
  const f=await orderLogisticsFixture();t.after(()=>f.close());const base='/conversations/'+f.cid+'/logistics';
  const expectedVersion=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')).version;
  const health=await f.request('/health');assert.equal(health.data.version,expectedVersion);
  const bootstrap=await f.request('/bootstrap','GET',undefined,f.ownerCookie);
  assert.equal(bootstrap.data.appRelease.version,expectedVersion);assert.equal(bootstrap.data.logisticsEnabled,true);
  f.assignments.assign(f.cid,f.ownerActor,{userId:f.ownerActor.id});
  f.assignments.heartbeat(f.ownerActor,{status:'offline'});f.assignments.heartbeat(f.supportActor,{status:'offline'});
  const before=f.snapshot();
  const listed=await f.request(base,'GET',undefined,f.supportCookie);
  assert.equal(listed.status,200);assert.equal(listed.data.orders[0].id,f.order.order_id);
  const detail=await f.request(base+'/lookup','POST',{orderId:f.order.order_id},f.supportCookie);
  assert.equal(detail.status,200);assert.equal(detail.data.order.id,f.order.order_id);assert.equal(detail.data.order.status,21);
  assert.match(detail.data.order.shippingLabel,/部分/);assert.equal(detail.data.packages.length,1);
  assert.equal(detail.data.packages[0].waybillId,'ZTO-SYNTHETIC-001');assert.equal(detail.data.packages[0].deliveryName,'中通快递');
  assert.equal(detail.data.packages[0].trace.available,false);assert.deepEqual(detail.data.packages[0].trace.events,[]);
  assert.ok(detail.data.checkedAt);assert.equal(f.snapshot(),before);assert.deepEqual(f.writes,[]);
  const text=JSON.stringify(detail.data);for(const hidden of ['PRIVATE-','synthetic-logistics-token','synthetic-logistics-buyer'])assert.equal(text.includes(hidden),false);
  assert.equal((await f.request(base+'/lookup','POST',{orderId:f.order.order_id},f.ownerCookie)).status,200);
});

test('logistics HTTP trace retrieval follows only a verified order package and leaves the conversation unchanged',async t=>{
  const f=await orderLogisticsFixture();t.after(()=>f.close());const base='/conversations/'+f.cid+'/logistics';
  f.addCallback({Event:'ewaybill_push_path',waybill_info:{ewaybill_order_id:'50001',waybill_id:'ZTO-SYNTHETIC-001',update_time:1795651200,status:1,desc:'快递已揽收'}});
  const before=f.snapshot(),detail=await f.request(base+'/lookup','POST',{orderId:f.order.order_id},f.supportCookie);
  assert.equal(detail.status,200);assert.equal(detail.data.packages[0].trace.available,true);
  assert.ok(detail.data.packages[0].trace.events.some(event=>event.description==='快件到达测试分拨中心'));
  const traceCalls=f.calls.filter(call=>call.path==='/channels/ec/logistics/ewaybill/biz/order/get');
  assert.equal(traceCalls.length,1);assert.deepEqual(traceCalls[0].payload,{ewaybill_order_id:'50001'});
  assert.equal(f.snapshot(),before);assert.deepEqual(f.writes,[]);assert.equal(JSON.stringify(detail.data).includes('PRIVATE-'),false);
});

test('logistics HTTP routes reject anonymous, pending, unaccepted and disabled employee sessions',async t=>{
  const f=await orderLogisticsFixture();t.after(()=>f.close());const base='/conversations/'+f.cid+'/logistics',lookup=base+'/lookup';
  assert.equal((await f.request(base)).status,401);assert.equal((await f.request(lookup,'POST',{orderId:f.order.order_id})).status,401);
  const pending=await f.request('/access/register','POST',{userId:'logistics_pending_staff',displayName:'待邀请客服',password:'synthetic-pending-staff-password'});
  assert.equal(pending.status,201);const pendingCookie=pending.cookie;
  assert.equal((await f.request(base,'GET',undefined,pendingCookie)).status,403);
  assert.equal((await f.request(lookup,'POST',{orderId:f.order.order_id},pendingCookie)).status,403);
  assert.equal((await f.request('/access/invitations','POST',{userId:'logistics_pending_staff'},f.ownerCookie)).status,200);
  assert.equal((await f.request(base,'GET',undefined,pendingCookie)).status,403);
  assert.equal((await f.request('/access/invitations/accept','POST',{},pendingCookie)).status,200);
  assert.equal((await f.request(base,'GET',undefined,pendingCookie)).status,200);
  f.access.revokeUser(f.ownerActor,pending.data.user.id,{disabled:true});
  assert.equal((await f.request(base,'GET',undefined,pendingCookie)).status,401);
  assert.equal((await f.request(lookup,'POST',{orderId:f.order.order_id},pendingCookie)).status,401);
  assert.deepEqual(f.writes,[]);
});

test('logistics HTTP lookup verifies the buyer before loading parcel traces and rechecks membership after an asynchronous order read',async t=>{
  const f=await orderLogisticsFixture();t.after(()=>f.close());const lookup='/conversations/'+f.cid+'/logistics/lookup';
  f.addCallback({Event:'ewaybill_push_path',waybill_info:{ewaybill_order_id:'50001',waybill_id:'ZTO-SYNTHETIC-001',update_time:1795651200,status:1,desc:'快递已揽收'}});
  f.order.openid='another-synthetic-buyer';
  const wrongBuyer=await f.request(lookup,'POST',{orderId:f.order.order_id,accountId:'a-forged-shop',openid:'another-synthetic-buyer'},f.supportCookie);
  assert.equal(wrongBuyer.status,403);assert.equal(f.calls.some(call=>call.path==='/channels/ec/logistics/ewaybill/biz/order/get'),false);
  f.order.openid='synthetic-logistics-buyer';
  f.state.onOrderRead=()=>f.db.prepare("UPDATE access_memberships SET status='revoked' WHERE user_id=?").run(f.supportActor.id);
  const revoked=await f.request(lookup,'POST',{orderId:f.order.order_id},f.supportCookie);
  assert.equal(revoked.status,401);assert.equal(JSON.stringify(revoked.data).includes('PRIVATE-'),false);assert.deepEqual(f.writes,[]);
});

test('logistics HTTP lookup retains full string order IDs and refuses unsafe numeric or malformed IDs without platform queries',async t=>{
  const f=await orderLogisticsFixture();t.after(()=>f.close());const lookup='/conversations/'+f.cid+'/logistics/lookup';
  assert.equal((await f.request(lookup,'POST',{orderId:f.order.order_id},f.supportCookie)).data.order.id,'3700000000000000001');
  const reads=f.calls.filter(call=>call.path==='/channels/ec/order/get').length;
  for(const bad of [3700000000000000001,'9'.repeat(33),'10001 OR 1=1','',{},null]){
    const result=await f.request(lookup,'POST',{orderId:bad},f.supportCookie);assert.equal(result.status,400);
  }
  assert.equal(f.calls.filter(call=>call.path==='/channels/ec/order/get').length,reads);assert.deepEqual(f.writes,[]);
});

test('logistics HTTP platform decoding preserves raw JSON uint64 order and waybill IDs before Number rounding',async t=>{
  const f=await orderLogisticsFixture();t.after(()=>f.close());f.state.numericIdentifiers=true;
  const electronicId='1900000000000000001';
  f.addCallback({Event:'ewaybill_push_path',waybill_info:{ewaybill_order_id:electronicId,waybill_id:'ZTO-SYNTHETIC-001',update_time:1795651200,status:1,desc:'快递已揽收'}});
  const detail=await f.request('/conversations/'+f.cid+'/logistics/lookup','POST',{orderId:'3700000000000000001'},f.supportCookie);
  assert.equal(detail.status,200);assert.equal(detail.data.order.id,'3700000000000000001');
  assert.equal(detail.data.packages[0].trace.available,true);
  assert.ok(detail.data.packages[0].trace.events.some(event=>event.description==='快件到达测试分拨中心'));
  const calls=f.calls.filter(call=>call.path==='/channels/ec/logistics/ewaybill/biz/order/get');
  assert.equal(calls.length,1);assert.equal(calls[0].payload.ewaybill_order_id,electronicId);assert.deepEqual(f.writes,[]);
});

test('logistics HTTP fails closed when the conversation shop no longer matches its stored WeChat buyer mapping',async t=>{
  const f=await orderLogisticsFixture();t.after(()=>f.close());const base='/conversations/'+f.cid+'/logistics';
  const initialCalls=f.calls.length;
  f.db.prepare('DELETE FROM conversation_accounts WHERE conversation_id=?').run(f.cid);
  assert.equal((await f.request(base,'GET',undefined,f.supportCookie)).status,409);
  assert.equal((await f.request(base+'/lookup','POST',{orderId:f.order.order_id},f.supportCookie)).status,409);
  assert.equal(f.calls.length,initialCalls);
  f.db.prepare('INSERT INTO conversation_accounts(conversation_id,account_id) VALUES (?,?)').run(f.cid,f.aid);
  const anotherShop=await f.request('/accounts','POST',{platform:'wechat',name:'物流错配隔离店'},f.ownerCookie);assert.equal(anotherShop.status,201);
  f.db.prepare('UPDATE conversation_accounts SET account_id=? WHERE conversation_id=?').run(anotherShop.data.id,f.cid);
  assert.equal((await f.request(base,'GET',undefined,f.supportCookie)).status,409);
  assert.equal((await f.request(base+'/lookup','POST',{orderId:f.order.order_id},f.supportCookie)).status,409);
  assert.equal(f.calls.length,initialCalls);
  f.db.prepare('UPDATE conversation_accounts SET account_id=? WHERE conversation_id=?').run(f.aid,f.cid);
  f.state.onOrderRead=()=>f.db.prepare('DELETE FROM conversation_accounts WHERE conversation_id=?').run(f.cid);
  assert.equal((await f.request(base+'/lookup','POST',{orderId:f.order.order_id},f.supportCookie)).status,409);
  assert.deepEqual(f.writes,[]);
});

test('logistics HTTP hides ambiguous same-number callback scans for different courier companies if full traces are unavailable',async t=>{
  const f=await orderLogisticsFixture();t.after(()=>f.close());
  const original=f.order.order_detail.delivery_info.delivery_product_info[0];
  f.order.order_detail.delivery_info.delivery_product_info.push({...structuredClone(original),delivery_id:'YTO',delivery_name:'圆通速递'});
  f.addCallback({Event:'ewaybill_push_path',waybill_info:{ewaybill_order_id:'50001',waybill_id:original.waybill_id,update_time:1795651200,status:5,desc:'只属于其中一个公司的签收记录'}});
  f.state.onWaybillRead=()=>{throw Error('Synthetic complete-trace service unavailable');};
  const detail=await f.request('/conversations/'+f.cid+'/logistics/lookup','POST',{orderId:f.order.order_id},f.supportCookie);
  assert.equal(detail.status,200);assert.equal(detail.data.packages.length,2);
  for(const parcel of detail.data.packages){assert.equal(parcel.trace.available,false);assert.deepEqual(parcel.trace.events,[]);}
  assert.ok(detail.data.warnings.length);assert.deepEqual(f.writes,[]);
});

test('logistics HTTP entry points reject mutation-shaped requests without touching the shop or conversation',async t=>{
  const f=await orderLogisticsFixture();t.after(()=>f.close());const base='/conversations/'+f.cid+'/logistics',before=f.snapshot(),calls=f.calls.length;
  for(const [method,path] of [['POST',base],['PUT',base],['DELETE',base],['GET',base+'/lookup']]){
    assert.equal((await f.request(path,method,method==='POST'||method==='PUT'?{orderId:f.order.order_id}:undefined,f.supportCookie)).status,403);
    assert.equal((await f.request(path,method,method==='POST'||method==='PUT'?{orderId:f.order.order_id}:undefined,f.ownerCookie)).status,405);
  }
  assert.equal(f.calls.length,calls);assert.equal(f.snapshot(),before);assert.deepEqual(f.writes,[]);
});

test('employee logistics access admits exactly list and lookup operations',()=>{
  const base='/api/conversations/c/logistics';
  for(const [method,path] of [['GET',base],['POST',base+'/lookup']])assert.equal(supportRouteAllowed(method,path),true);
  for(const [method,path] of [['POST',base],['GET',base+'/lookup'],['PUT',base],['DELETE',base],['POST',base+'/ship'],['POST',base+'/execute'],['POST',base+'/lookup/extra']])assert.equal(supportRouteAllowed(method,path),false);
});
