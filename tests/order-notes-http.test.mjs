import test from 'node:test';
import assert from 'node:assert/strict';
import {orderNotesFixture} from './helpers/order-notes-http-fixture.mjs';
import {supportRouteAllowed} from '../server/access.mjs';

test('HTTP order-note routes preserve scope, expose no delivery PII and reach only the verified merchant-note endpoint',async t=>{
  const f=await orderNotesFixture();t.after(()=>f.close());const base='/conversations/'+f.cid+'/order-notes';
  assert.equal((await f.request(base)).status,401);
  const listed=await f.request(base,'GET',undefined,f.ownerCookie);assert.equal(listed.status,200);assert.equal(listed.data.orders[0].id,'10001');
  const message=f.db.prepare("SELECT id FROM messages WHERE conversation_id=? AND role='buyer'").get(f.cid);
  const card=await f.request('/conversations/'+f.cid+'/messages/'+message.id+'/card','GET',undefined,f.ownerCookie);
  assert.equal(card.status,200);assert.equal(card.data.id,'10001');assert.ok(!JSON.stringify(card.data).includes('PRIVATE-FIXTURE'));
  assert.equal(Object.hasOwn(card.data.order,'merchantNote'),false);
  const detail=await f.request(base+'/lookup','POST',{orderId:'10001'},f.ownerCookie);
  assert.equal(detail.status,200);assert.equal(detail.data.canWrite,true);assert.ok(!JSON.stringify(detail.data).includes('PRIVATE-FIXTURE'));
  const local=await f.request(base,'PUT',{orderId:'10001',text:'内部交接备注',expectedVersion:0},f.ownerCookie);
  assert.equal(local.status,200);assert.equal(local.data.internal.text,'内部交接备注');assert.equal(f.writes.length,0);
  const plan=await f.request(base+'/prepare','POST',{orderId:'10001',text:'同步到微信的商家备注',expectedPlatformHash:local.data.platform.snapshotHash},f.ownerCookie);
  assert.equal(plan.status,200);assert.equal(plan.data.state,'prepared');assert.equal(f.writes.length,0);
  const saved=await f.request(base+'/execute','POST',{planId:plan.data.id,previewHash:plan.data.previewHash,confirm:true},f.ownerCookie);
  assert.equal(saved.status,200);assert.equal(saved.data.state,'saved');assert.equal(saved.data.result.submission,'accepted');assert.equal(saved.data.result.verification,'matched');assert.ok(saved.data.result.verifiedAt);assert.match(saved.data.result.message,/不代表仓库已读取/);assert.deepEqual(f.writes,[{order_id:'10001',merchant_notes:'同步到微信的商家备注',merchant_notes_tag_color:3}]);
  const fresh=await f.request(base+'/lookup','POST',{orderId:'10001'},f.ownerCookie);assert.equal(fresh.data.internal.text,'内部交接备注');assert.equal(fresh.data.platform.text,'同步到微信的商家备注');assert.equal(fresh.data.history.length,2);
});

test('HTTP aftersales lookup discloses the read-only original order note only to a current session',async t=>{
  const f=await orderNotesFixture();
  t.after(()=>f.close());
  const path='/conversations/'+f.cid+'/aftersales/lookup',body={orderId:'10001'};
  assert.equal((await f.request(path,'POST',body)).status,401);
  const result=await f.request(path,'POST',body,f.ownerCookie);
  assert.equal(result.status,200);
  assert.deepEqual(result.data.order.merchantNote,{available:true,text:'原商家备注'});
  assert.doesNotMatch(JSON.stringify(result.data),/PRIVATE-FIXTURE/);
  f.onOrderRead(async()=>{
    const logout=await f.request('/access/logout','POST',{},f.ownerCookie);
    assert.equal(logout.status,200);
  });
  const revoked=await f.request(path,'POST',body,f.ownerCookie);
  assert.equal(revoked.status,401);
  assert.doesNotMatch(JSON.stringify(revoked.data),/原商家备注/);
  assert.equal(f.writes.length,0);
});

test('employee route permissions admit only the explicit order-note operations',()=>{
  const base='/api/conversations/c/order-notes';
  for(const[method,path]of[['GET',base],['PUT',base],['POST',base+'/lookup'],['POST',base+'/prepare'],['POST',base+'/execute']])assert.equal(supportRouteAllowed(method,path),true);
  for(const[method,path]of[['DELETE',base],['GET',base+'/execute'],['POST',base],['PUT',base+'/execute'],['POST',base+'/bulk']])assert.equal(supportRouteAllowed(method,path),false);
});
