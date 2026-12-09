import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {orderShippingAddressFixture} from './helpers/order-shipping-address-http-fixture.mjs';
import {supportRouteAllowed} from '../server/access.mjs';

const noPrivate=value=>assert.doesNotMatch(JSON.stringify(value),/PRIVATE-SHIPPING-|13900001234|synthetic-shipping-address-token|PRIVATE-UPSTREAM/);
async function fixture(t){const f=await orderShippingAddressFixture();t.after(()=>f.close());return f;}

test('only the explicit authenticated manual POST reveals projected official order shipping details',async t=>{
  const f=await fixture(t);assert.equal(f.state.decodeReads,0);
  const before=f.privateSnapshot(),result=await f.lookup();
  assert.equal(result.status,200);assert.equal(result.data.source,'wechat-sensitiveinfo-decode');assert.equal(result.data.accountId,f.aid);assert.equal(result.data.orderId,f.orderId);assert.equal(result.data.writeEnabled,false);
  assert.equal(result.data.current.recipientName,'PRIVATE-SHIPPING-RECIPIENT');assert.equal(result.data.current.phone,'13900001234');assert.equal(result.data.current.detail,'PRIVATE-SHIPPING-DETAIL');
  assert.equal(result.data.current.masked,false);assert.equal(result.data.pending,null);assert.ok(result.data.checkedAt);
  assert.equal(f.state.decodeReads,1);assert.equal(f.state.orderReads,2);
  assert.deepEqual(f.calls.filter(call=>call.path!=='/cgi-bin/stable_token').map(call=>call.path),['/channels/ec/order/get','/channels/ec/order/sensitiveinfo/decode','/channels/ec/order/get']);
  assert.equal(f.privateSnapshot(),before,'manual read must not persist PII, order edits, messages, queues or learning entries');
  assert.match(result.headers.get('cache-control')||'',/no-store/);
});

test('a current invited employee can manually view the same order with their own session',async t=>{
  const f=await fixture(t),result=await f.lookup(f.supportCookie);
  assert.equal(result.status,200);assert.equal(result.data.current.recipientName,'PRIVATE-SHIPPING-RECIPIENT');assert.equal(f.state.decodeReads,1);
});

test('anonymous, pending, unaccepted and disabled accounts never trigger sensitive decoding',async t=>{
  const f=await fixture(t);assert.equal((await f.lookup('')).status,401);
  const registered=await f.request('/access/register','POST',{userId:'shipping_unaccepted_staff',displayName:'合成待邀请员工',password:'synthetic-shipping-new-password'});assert.equal(registered.status,201);
  assert.equal((await f.lookup(registered.cookie)).status,403);
  assert.equal((await f.request('/access/invitations','POST',{userId:'shipping_unaccepted_staff'},f.ownerCookie)).status,200);
  assert.equal((await f.lookup(registered.cookie)).status,403);
  f.access.revokeUser(f.ownerActor,f.supportActor.id,{disabled:true});assert.equal((await f.lookup(f.supportCookie)).status,401);
  assert.equal(f.state.decodeReads,0);assert.equal(f.state.orderReads,0);
});

test('employee permissions admit exactly POST shipping-address and no arbitrary decode or write route',()=>{
  const path='/api/conversations/synthetic/shipping-address';assert.equal(supportRouteAllowed('POST',path),true);
  for(const [method,suffix] of [['GET',''],['PUT',''],['DELETE',''],['POST','/decode'],['POST','/update'],['POST','/execute'],['POST','/extra']])assert.equal(supportRouteAllowed(method,path+suffix),false);
  assert.equal(supportRouteAllowed('POST','/api/wechat/synthetic/order/sensitiveinfo/decode'),false);
});

test('malformed order IDs and unsupported method routes cannot reach any sensitive API',async t=>{
  const f=await fixture(t);
  for(const orderId of [null,1234567890123456789,'','9'.repeat(33),'10000 OR 1=1',{},['3700000000000000001']])assert.equal((await f.lookup(f.ownerCookie,{orderId})).status,400);
  for(const method of ['GET','PUT','DELETE'])assert.notEqual((await f.request(f.path,method,method==='GET'?undefined:{orderId:f.orderId},f.ownerCookie)).status,200);
  for(const suffix of ['/decode','/update','/execute'])assert.notEqual((await f.request(f.path+suffix,'POST',{orderId:f.orderId},f.ownerCookie)).status,200);
  assert.equal(f.state.decodeReads,0);assert.equal(f.state.orderReads,0);
});

test('strict current order ownership rejects another buyer and a gift giver before decode',async t=>{
  for(const gift of [false,true]){
    const f=await fixture(t);f.order.openid='other-synthetic-buyer';if(gift)f.order.present_giver_openid=f.buyerId;
    const result=await f.lookup(f.supportCookie,{orderId:f.orderId,openid:'other-synthetic-buyer',accountId:'forged-shop'});
    assert.equal(result.status,403);noPrivate(result.data);assert.equal(f.state.decodeReads,0);
  }
});

test('scope, membership and conversation changes at either asynchronous step invalidate the result',async t=>{
  for(const phase of ['order','decode'])for(const change of ['member','buyer','account','version','mode']){
    const f=await fixture(t),mutate=()=>{
      if(change==='member')f.db.prepare("UPDATE access_memberships SET status='revoked' WHERE user_id=?").run(f.supportActor.id);
      if(change==='buyer')f.db.prepare('UPDATE wechat_buyers SET open_id=? WHERE conversation_id=?').run('changed-synthetic-buyer',f.cid);
      if(change==='account')f.db.prepare('DELETE FROM conversation_accounts WHERE conversation_id=?').run(f.cid);
      if(change==='version')f.db.prepare('UPDATE conversations SET version=version+1 WHERE id=?').run(f.cid);
      if(change==='mode')f.db.prepare("UPDATE conversations SET mode='human',version=version+1 WHERE id=?").run(f.cid);
    };
    if(phase==='order')f.state.onOrderRead=mutate;else f.state.onDecode=mutate;
    const result=await f.lookup(f.supportCookie);assert.ok([401,403,409].includes(result.status),phase+'/'+change+': '+JSON.stringify(result.data));noPrivate(result.data);
    if(phase==='order')assert.equal(f.state.decodeReads,0);
  }
});

test('logout while an official decode is in flight prevents PII from reaching the expired HTTP session',async t=>{
  const f=await fixture(t);f.state.onDecode=async()=>assert.equal((await f.request('/access/logout','POST',{},f.supportCookie)).status,200);
  const result=await f.lookup(f.supportCookie);assert.equal(result.status,401);noPrivate(result.data);assert.equal(f.state.decodeReads,1);
});

test('the final official order read catches ownership or address changes before returning decoded data',async t=>{
  for(const change of ['owner','address']){
    const f=await fixture(t);f.state.onOrderRead=count=>{if(count!==2)return;if(change==='owner')f.order.openid='changed-owner';else f.order.order_detail.delivery_info.address_info.detail_info='已经变更的合成地址';};
    const result=await f.lookup();assert.ok([403,409].includes(result.status));noPrivate(result.data);assert.equal(f.state.decodeReads,1);
  }
});

test('decode permission, quota and network failures remain sanitized and never retry or claim a write',async t=>{
  for(const errcode of [10020123,10020198,10020248,10020501,10020503,-1]){
    const f=await fixture(t);f.state.decoded={errcode,errmsg:'PRIVATE-SHIPPING-ERROR 13900001234'};
    const result=await f.lookup();assert.notEqual(result.status,200);noPrivate(result.data);assert.equal(f.state.decodeReads,1);
    if([10020123,10020198].includes(errcode)){assert.equal(result.status,429);assert.equal(result.data.code,'SHIPPING_ADDRESS_LIMIT');}
  }
  const f=await fixture(t);f.state.onDecode=()=>{throw new Error('PRIVATE-SHIPPING-NETWORK 13900001234');};
  const result=await f.lookup();assert.notEqual(result.status,200);noPrivate(result.data);assert.equal(f.state.decodeReads,1);
});

test('manual decoding never adds clear address data to bootstrap, chat, training or an ordinary order card',async t=>{
  const logs=[];t.mock.method(console,'error',(...args)=>logs.push(args));t.mock.method(console,'warn',(...args)=>logs.push(args));
  const f=await fixture(t),result=await f.lookup();assert.equal(result.status,200);
  for(const path of ['/bootstrap','/training/human-learning','/training/experience','/training/coach/rules']){
    const response=await f.request(path,'GET',undefined,f.ownerCookie);assert.equal(response.status,200,path);noPrivate(response.data);
  }
  const card=f.db.prepare("SELECT id FROM messages WHERE conversation_id=? AND role='buyer' ORDER BY rowid DESC LIMIT 1").get(f.cid);
  const cardResponse=await f.request('/conversations/'+f.cid+'/messages/'+card.id+'/card','GET',undefined,f.ownerCookie);assert.equal(cardResponse.status,200);noPrivate(cardResponse.data);
  noPrivate(f.privateSnapshot());assert.equal(f.state.decodeReads,1);
  noPrivate(logs);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM wechat_outbox').get().n,0);
});

test('pending-review addresses and virtual phones remain distinct from effective current shipping details',async t=>{
  const f=await fixture(t),before=f.privateSnapshot();
  f.decoded.address_info.tel_number='138****5678';
  f.decoded.virtual_number_info={virtual_number:'9501300000000',extension:'6789',expiration:4102444800};
  f.order.order_detail.delivery_info.address_under_review={user_name:'PENDING-ONLY-NAME',tel_number:'137****4321',province_name:'PENDING-ONLY-PROVINCE',city_name:'PENDING-ONLY-CITY',county_name:'PENDING-ONLY-DISTRICT',detail_info:'PENDING-ONLY-ADDRESS'};
  f.order.order_detail.delivery_info.address_apply_time=1796284800;
  const result=await f.lookup(f.supportCookie);assert.equal(result.status,200);
  assert.equal(result.data.current.recipientName,'PRIVATE-SHIPPING-RECIPIENT');assert.equal(result.data.current.phoneType,'masked');assert.equal(result.data.current.masked,true);
  assert.equal(result.data.current.virtualPhone.number,'9501300000000');assert.equal(result.data.current.virtualPhone.extension,'6789');assert.equal(result.data.current.virtualPhone.expired,false);
  assert.equal(result.data.pending.status,'pending-review');assert.equal(result.data.pending.effective,false);assert.equal(result.data.pending.address.recipientName,'PENDING-ONLY-NAME');assert.equal(result.data.pending.address.masked,true);
  assert.doesNotMatch(JSON.stringify(result.data.current),/PENDING-ONLY/);assert.match(result.data.warnings.join(''),/尚未生效/);
  assert.equal(f.privateSnapshot(),before);assert.equal(f.state.decodeReads,1);
});

test('arbitrary local or different-channel conversations cannot borrow the verified buyer scope',async t=>{
  const f=await fixture(t),cid=randomUUID();
  f.db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run(cid,'无远端买家的合成会话',null,'seat-presale','ai',0,new Date().toISOString());
  f.db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run(cid,f.aid);
  const result=await f.request('/conversations/'+cid+'/shipping-address','POST',{orderId:f.orderId,conversationId:f.cid,accountId:f.aid,openid:f.buyerId},f.ownerCookie);
  assert.ok([400,403,409].includes(result.status));noPrivate(result.data);assert.equal(f.state.decodeReads,0);assert.equal(f.state.orderReads,0);
});
