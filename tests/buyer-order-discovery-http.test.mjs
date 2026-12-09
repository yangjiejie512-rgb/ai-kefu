import test from 'node:test';
import assert from 'node:assert/strict';
import {orderLogisticsFixture} from './helpers/order-logistics-http-fixture.mjs';

test('authenticated support can discover current-buyer orders without a card, takeover or writes',async t=>{
  const f=await orderLogisticsFixture();t.after(()=>f.close());
  f.db.prepare('DELETE FROM messages WHERE conversation_id=?').run(f.cid);
  f.state.orderList=[f.order.order_id];
  const before=f.snapshot(),result=await f.request('/conversations/'+f.cid+'/buyer-orders','POST',{lookbackDays:28},f.supportCookie);
  assert.equal(result.status,200);assert.equal(result.data.searchComplete,true);assert.equal(result.data.orders[0].id,f.order.order_id);
  assert.equal(result.data.orders[0].products[0].title,'物流测试大衣');assert.equal(result.data.orders[0].products[0].sku,'尺码：XL');
  assert.equal(f.snapshot(),before);assert.equal(f.writes.length,0);
  assert.doesNotMatch(JSON.stringify(result.data),/PRIVATE-|openid|open_id|merchant_notes|tel_number/);
  const lists=f.calls.filter(call=>call.path==='/channels/ec/order/list/get');assert.ok(lists.length>0);
  for(const call of lists)assert.equal(call.payload.openid,'synthetic-logistics-buyer');
});

test('buyer discovery denies anonymous and disabled staff and rejects supplied identities',async t=>{
  const f=await orderLogisticsFixture();t.after(()=>f.close());const path='/conversations/'+f.cid+'/buyer-orders';
  assert.equal((await f.request(path,'POST',{})).status,401);
  const before=f.calls.length;
  assert.equal((await f.request(path,'POST',{openid:'forged'},f.supportCookie)).status,400);assert.equal(f.calls.length,before);
  f.db.prepare('UPDATE access_users SET disabled=1 WHERE id=?').run(f.supportActor.id);
  assert.equal((await f.request(path,'POST',{},f.supportCookie)).status,401);assert.equal(f.calls.length,before);
});

test('buyer discovery rechecks staff membership after awaited reads and never returns foreign order details',async t=>{
  const f=await orderLogisticsFixture();t.after(()=>f.close());const path='/conversations/'+f.cid+'/buyer-orders';f.state.orderList=[f.order.order_id];
  f.state.order.openid='foreign';let result=await f.request(path,'POST',{},f.supportCookie);
  assert.equal(result.status,200);assert.deepEqual(result.data.orders,[]);assert.equal(result.data.searchComplete,false);
  assert.doesNotMatch(JSON.stringify(result.data),/PRIVATE-|foreign/);
  f.state.order.openid='synthetic-logistics-buyer';
  f.state.onOrderRead=()=>f.db.prepare('UPDATE access_users SET disabled=1 WHERE id=?').run(f.supportActor.id);
  result=await f.request(path,'POST',{},f.supportCookie);assert.equal(result.status,401);assert.equal(result.data.orders,undefined);
});
