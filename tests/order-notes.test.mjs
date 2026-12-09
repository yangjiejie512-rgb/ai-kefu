import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {createAccessControl} from '../server/access.mjs';
import {createOrderNotes} from '../server/order-notes.mjs';

const clone=value=>structuredClone(value);
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
function fixture(t,{applyWrites=true}={}){
  const db=openStore(':memory:');createAccessControl(db);let time=1_800_000_000_000;
  for(const [id,role] of [['owner','owner'],['support','support'],['other','support']])db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run(id,id,'姓名-'+id,role,'not-a-real-password-hash',0,now(),now());
  for(const cid of ['chat-one','chat-two'])db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run(cid,'测试买家',null,'seat-presale','human',0,now());
  const data={buyer:{account_id:'shop-one',open_id:'buyer-one'},order:{order_id:'3700000000000000001',openid:'buyer-one',status:30,order_detail:{price_info:{order_price:12000},product_infos:[{title:'测试衣服',sku_cnt:2}],ext_info:{merchant_notes:'原来的微信备注',merchant_notes_tag_color:2},delivery_info:{address_info:{tel_number:'PRIVATE-PHONE',detail_info:'PRIVATE-ADDRESS'}}}}};
  const calls=[],writes=[];let onRead=null,onWrite=null,response={errcode:0},assignee='support',member=true;
  const platformCall=async(account,path,payload)=>{calls.push({account,path,payload:clone(payload)});if(path==='order/get'){if(onRead)await onRead();return {errcode:0,order:clone(data.order)};}writes.push({account,path,payload:clone(payload)});if(onWrite)await onWrite();if(applyWrites&&response?.errcode===0)data.order.order_detail.ext_info.merchant_notes=payload.merchant_notes;return clone(response);};
  const args={db,platformCall,getBuyer:()=>clone(data.buyer),clock:()=>time,isMember:()=>member,assertAssignee:(cid,by)=>{if(by.role!=='owner'&&by.id!==assignee)throw Object.assign(new Error('会话已被其他客服接待'),{status:409});}};
  const api=createOrderNotes(args),support={id:'support',role:'owner'},owner={id:'owner'},other={id:'other'};t.after(()=>db.close());
  const lookup=(actor=support,cid='chat-one')=>api.lookup(cid,{orderId:data.order.order_id},actor);
  const save=(text='内部处理记录',expectedVersion=0,actor=support,cid='chat-one')=>api.save(cid,{orderId:data.order.order_id,text,expectedVersion},actor);
  const prepare=async(text='新的微信备注',actor=support,cid='chat-one')=>{const detail=await lookup(actor,cid);return api.prepare(cid,{orderId:data.order.order_id,text,expectedPlatformHash:detail.platform.snapshotHash},actor);};
  const execute=(plan,actor=support,extra={},cid='chat-one')=>api.execute(cid,{planId:plan.id,previewHash:plan.previewHash,confirm:true,...extra},actor);
  return {db,api,args,data,calls,writes,support,owner,other,lookup,save,prepare,execute,onRead:fn=>{onRead=fn;},onWrite:fn=>{onWrite=fn;},respond:next=>{response=next;},advance:ms=>{time+=ms;},assign:id=>{assignee=id;},membership:next=>{member=next;}};
}

test('lookup authenticates exact buyer/order and exposes only the reviewed order summary',async t=>{
  const f=fixture(t),detail=await f.lookup();assert.equal(detail.order.id,'3700000000000000001');assert.equal(detail.order.paidCents,12000);assert.equal(detail.platform.text,'原来的微信备注');assert.equal(detail.platform.tagColor,2);assert.equal(detail.canWrite,true);assert.deepEqual(detail.internal,{text:'',version:0,updatedAt:null,updatedBy:null});assert.equal(JSON.stringify(detail).includes('PRIVATE-'),false);assert.equal(JSON.stringify(detail).includes('buyer-one'),false);
  f.data.order.openid='other-buyer';await assert.rejects(f.lookup(),e=>e.status===403);f.data.order.present_giver_openid='buyer-one';assert.equal((await f.lookup()).order.id,f.data.order.order_id);delete f.data.order.present_giver_openid;f.data.order.openid='buyer-one';
  await assert.rejects(f.api.lookup('chat-one',{orderId:'3700000000000000002'},f.support),e=>e.status===502);for(const bad of [9007199254740992,'1 OR 1=1',' 123',{},null])await assert.rejects(f.api.lookup('chat-one',{orderId:bad},f.support));assert.equal(f.writes.length,0);
});

test('list offers callback order cards without authorizing them and shares verified orders across conversations',async t=>{
  const f=fixture(t);for(const [i,id] of ['77777',9007199254740992,'injected'].entries())f.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run('card-'+i,'chat-one','buyer','订单卡片',JSON.stringify({orderCard:{id}}),now());
  assert.deepEqual(f.api.list('chat-one',f.support).orders,[{id:'77777',verified:false}]);assert.equal(f.calls.length,0);await f.lookup();assert.ok(f.api.list('chat-two',f.other).orders.some(o=>o.id===f.data.order.order_id&&o.verified));
  f.data.buyer.account_id='shop-two';assert.deepEqual(f.api.list('chat-two',f.other).orders,[]);f.data.buyer.account_id='shop-one';f.data.buyer.open_id='another';assert.deepEqual(f.api.list('chat-two',f.other).orders,[]);
});

test('internal notes use optimistic versions, preserve clears and share full-team provenance without platform writes',async t=>{
  const f=fixture(t);let saved=await f.save('  买家要求周五处理\n同事请留意  ');assert.equal(saved.internal.text,'买家要求周五处理\n同事请留意');assert.equal(saved.internal.version,1);assert.equal(saved.history[0].actorName,'姓名-support');assert.equal(saved.history[0].kind,'internal');assert.equal(f.writes.length,0);
  const shared=await f.lookup(f.other,'chat-two');assert.deepEqual(shared.internal,saved.internal);assert.equal(shared.history[0].text,saved.internal.text);assert.equal(shared.canWrite,false);await assert.rejects(f.save('被覆盖',0),e=>e.status===409);assert.equal((await f.lookup()).internal.version,1);
  saved=await f.save('  ',1);assert.equal(saved.internal.text,'');assert.equal(saved.internal.version,2);assert.equal(saved.history.length,2);await f.save('',2);assert.equal((await f.lookup()).history.length,2);
  for(const version of [undefined,null,-1,1.5,'2'])await assert.rejects(f.api.save('chat-one',{orderId:f.data.order.order_id,text:'x',expectedVersion:version},f.support));
});

test('internal notes and platform locks isolate the same numeric order across shop accounts',async t=>{
  const f=fixture(t);await f.save('店铺一');const plan=await f.prepare();f.onWrite(()=>{throw new Error('network timeout');});assert.equal((await f.execute(plan)).state,'unknown');
  f.data.buyer.account_id='shop-two';assert.equal((await f.lookup()).internal.version,0);await f.save('店铺二');assert.equal((await f.lookup()).internal.text,'店铺二');f.onWrite(null);assert.equal((await f.execute(await f.prepare('店铺二平台备注'))).state,'saved');
  f.data.buyer.account_id='shop-one';assert.equal((await f.lookup()).internal.text,'店铺一');assert.equal((await f.lookup()).plans[0].state,'unknown');assert.equal(f.writes[0].account,'shop-one');assert.equal(f.writes[1].account,'shop-two');
});

test('both note kinds enforce Unicode code-point limits, trim before measuring and allow intentional clears',async t=>{
  const f=fixture(t);await f.save('  '+'😀'.repeat(2000)+'  ');await assert.rejects(f.save('😀'.repeat(2001),1),/最多2000字/);for(const value of [{},null,'bad\u0000text','\ud800'])await assert.rejects(f.save(value,1));
  const plan=await f.prepare('  '+'😀'.repeat(500)+'  ');assert.equal([...plan.text].length,500);await assert.rejects(f.prepare('😀'.repeat(501)),/最多500字/);const clear=await f.prepare('  ');assert.equal(clear.text,'');await f.execute(clear);assert.equal(f.writes[0].payload.merchant_notes,'');
});

test('current active membership, role, manual mode and assignment protect every write',async t=>{
  const f=fixture(t);await assert.rejects(f.save('x',0,f.other),e=>e.status===409);assert.equal((await f.lookup(f.other)).canWrite,false);assert.equal((await f.save('店主记录',0,f.owner)).internal.version,1);
  f.db.prepare("UPDATE conversations SET mode='ai' WHERE id='chat-one'").run();assert.equal((await f.lookup()).canWrite,false);await assert.rejects(f.save('x',1),e=>e.status===409);await assert.rejects(f.prepare(),e=>e.status===409);f.db.prepare("UPDATE conversations SET mode='human' WHERE id='chat-one'").run();
  f.db.prepare("UPDATE access_users SET disabled=1 WHERE id='support'").run();assert.throws(()=>f.api.list('chat-one',f.support),e=>e.status===401&&e.isAccessError);f.db.prepare("UPDATE access_users SET disabled=0 WHERE id='support'").run();f.membership(false);await assert.rejects(f.lookup(),e=>e.status===401);assert.equal(f.writes.length,0);
});

test('read completion rechecks membership, actor, buyer/account context, human mode and assignment',async t=>{
  for(const mutate of [f=>f.membership(false),f=>f.db.prepare("UPDATE access_users SET disabled=1 WHERE id='support'").run(),f=>{f.data.buyer.account_id='new-shop';},f=>{f.data.buyer.open_id='new-buyer';},f=>f.db.prepare("UPDATE conversations SET mode='ai' WHERE id='chat-one'").run(),f=>f.assign('other')]){
    const f=fixture(t);f.onRead(()=>mutate(f));await assert.rejects(f.save());assert.equal(f.db.prepare('SELECT COUNT(*) n FROM order_notes').get().n,0);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM order_note_history').get().n,0);assert.equal(f.writes.length,0);
  }
  const f=fixture(t);f.onRead(()=>{f.data.buyer.account_id='new-shop';});await assert.rejects(f.lookup(),e=>e.status===409);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM order_note_links').get().n,0);
});

test('successful platform submission uses the verified official payload, preserves tag color and never changes internal notes',async t=>{
  const f=fixture(t);await f.save('只供团队查看');const plan=await f.prepare('  微信平台可见  ');assert.equal(plan.state,'prepared');assert.equal(plan.previousText,'原来的微信备注');assert.equal(f.writes.length,0);assert.equal((await f.prepare('微信平台可见')).id,plan.id);
  const saved=await f.execute(plan);assert.equal(saved.state,'saved');assert.equal(saved.result.submission,'accepted');assert.equal(saved.result.verification,'matched');assert.ok(saved.result.verifiedAt);assert.match(saved.result.message,/不代表仓库已读取/);assert.deepEqual(f.writes[0],{account:'shop-one',path:'order/merchantnotes/update',payload:{order_id:'3700000000000000001',merchant_notes:'微信平台可见',merchant_notes_tag_color:2}});assert.equal((await f.lookup()).internal.text,'只供团队查看');assert.equal((await f.lookup()).history[0].state,'saved');assert.equal((await f.execute(plan)).state,'saved');assert.equal(f.writes.length,1);
});

test('platform previews bind exact content, conversation, context, freshness and five-minute expiration',async t=>{
  const f=fixture(t),detail=await f.lookup(),plan=await f.prepare();await assert.rejects(f.execute(plan,f.support,{confirm:false}));await assert.rejects(f.execute(plan,f.support,{previewHash:'0'.repeat(64)}),e=>e.status===409);await assert.rejects(f.execute(plan,f.support,{},'chat-two'),e=>e.status===404);
  f.data.order.order_detail.ext_info.merchant_notes='微信后台同事新改';await assert.rejects(f.api.prepare('chat-one',{orderId:f.data.order.order_id,text:'覆盖',expectedPlatformHash:detail.platform.snapshotHash},f.support),e=>e.status===409);await assert.rejects(f.execute(plan),e=>e.status===409);f.data.order.order_detail.ext_info.merchant_notes=plan.previousText;
  f.data.order.order_detail.ext_info.merchant_notes_tag_color=4;await assert.rejects(f.execute(plan),e=>e.status===409);f.data.order.order_detail.ext_info.merchant_notes_tag_color=2;f.advance(300_000);await assert.rejects(f.execute(plan),/过期/);assert.equal(f.writes.length,0);
});

test('prepare and execute recheck authorization and context after asynchronous freshness checks',async t=>{
  for(const mutate of [f=>f.membership(false),f=>f.assign('other'),f=>{f.data.buyer.account_id='new-shop';},f=>{f.data.buyer.open_id='new-buyer';},f=>f.db.prepare("UPDATE conversations SET mode='ai' WHERE id='chat-one'").run(),f=>f.advance(300_000)]){
    const f=fixture(t),plan=await f.prepare();f.onRead(()=>mutate(f));await assert.rejects(f.execute(plan));assert.equal(f.writes.length,0);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM order_note_history').get().n,0);
  }
  const f=fixture(t),detail=await f.lookup();f.onRead(()=>f.assign('other'));await assert.rejects(f.api.prepare('chat-one',{orderId:f.data.order.order_id,text:'new',expectedPlatformHash:detail.platform.snapshotHash},f.support),e=>e.status===409);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM order_note_plans').get().n,0);
});

test('concurrent saves reject stale versions and concurrent confirmations submit exactly once',async t=>{
  const f=fixture(t),reads=deferred(),releaseRead=deferred();let count=0;f.onRead(async()=>{if(++count===2)reads.resolve();await releaseRead.promise;});const one=f.save('first'),two=f.save('second');await reads.promise;releaseRead.resolve();const results=await Promise.allSettled([one,two]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.filter(r=>r.status==='rejected'&&r.reason.status===409).length,1);f.onRead(null);
  const plan=await f.prepare(),started=deferred(),release=deferred();f.onWrite(async()=>{started.resolve();await release.promise;});const first=f.execute(plan);await started.promise;assert.equal((await f.execute(plan)).state,'executing');release.resolve();assert.equal((await first).state,'saved');assert.equal(f.writes.length,1);assert.equal(f.db.prepare("SELECT COUNT(*) n FROM order_note_history WHERE kind='platform'").get().n,1);
});

test('different plans and conversations cannot bypass a pending per-shop order synchronization lock',async t=>{
  const f=fixture(t),one=await f.prepare('one'),two=await f.prepare('two',f.owner,'chat-two'),entered=deferred(),release=deferred();f.onWrite(async()=>{entered.resolve();await release.promise;});const first=f.execute(one);await entered.promise;await assert.rejects(f.execute(two,f.owner,{},'chat-two'),e=>e.status===409);await assert.rejects(f.prepare('three'),e=>e.status===409);release.resolve();await first;assert.equal(f.writes.length,1);
});

test('timeouts or missing acknowledgements stay unknown without retries; exact fresh verification reconciles',async t=>{
  const f=fixture(t),plan=await f.prepare();f.onWrite(()=>{throw new Error('PRIVATE-token-provider-stack');});const result=await f.execute(plan);assert.equal(result.state,'unknown');assert.equal(JSON.stringify(result).includes('PRIVATE-'),false);assert.equal((await f.execute(plan)).state,'unknown');await assert.rejects(f.prepare('new request'),e=>e.status===409);assert.equal((await f.lookup()).plans[0].state,'unknown');assert.equal(f.writes.length,1);
  f.data.order.order_detail.ext_info.merchant_notes=plan.text;const reconciled=await f.lookup();assert.equal(reconciled.plans[0].state,'reconciled');assert.equal(reconciled.history[0].state,'reconciled');assert.match(reconciled.plans[0].result.message,/重新查询/);f.onWrite(null);assert.equal((await f.prepare('after verification')).state,'prepared');
  const g=fixture(t),unconfirmed=await g.prepare();g.respond({});assert.equal((await g.execute(unconfirmed)).state,'unknown');assert.equal(g.writes.length,1);
});

test('nonzero platform rejections remain failed while system busy is uncertain and success requires numeric errcode zero',async t=>{
  for(const [response,state] of [[{errcode:40097,errmsg:'PRIVATE-error'},'failed'],[{errcode:100003},'failed'],[{errcode:-1},'unknown'],[{errcode:'0'},'unknown'],[{errcode:0},'saved']]){const f=fixture(t),plan=await f.prepare();f.respond(response);const result=await f.execute(plan);assert.equal(result.state,state);assert.equal(JSON.stringify(result).includes('PRIVATE-'),false);assert.equal(f.writes.length,1);}
  const f=fixture(t),plan=await f.prepare();f.onWrite(()=>{throw Object.assign(new Error('PRIVATE-error'),{platformRejected:true,wechatCode:48001});});assert.equal((await f.execute(plan)).state,'failed');
});

test('interrupted executing records become unknown on restart and do not get transmitted again',async t=>{
  const f=fixture(t),plan=await f.prepare();f.db.prepare("UPDATE order_note_plans SET state='executing' WHERE id=?").run(plan.id);const restarted=createOrderNotes(f.args);assert.equal(restarted.list('chat-one',f.support).plans[0].state,'unknown');assert.equal((await restarted.execute('chat-one',{planId:plan.id,previewHash:plan.previewHash,confirm:true},f.support)).state,'unknown');assert.equal(f.writes.length,0);
});

test('context changes while a platform write is in flight do not expose a mismatched result or lose the original audit',async t=>{
  const f=fixture(t),plan=await f.prepare();f.onWrite(()=>{f.data.buyer.account_id='new-shop';});await assert.rejects(f.execute(plan),e=>e.status===409);assert.equal(f.db.prepare('SELECT state,account_id FROM order_note_plans WHERE id=?').get(plan.id).state,'submitted');assert.equal(f.db.prepare('SELECT account_id FROM order_note_history').get().account_id,'shop-one');assert.equal(f.writes.length,1);assert.equal(f.api.list('chat-one',f.support).plans.length,0);
});

test('unavailable platform fields still allow verified internal notes while unsafe platform overwrites are blocked',async t=>{
  const f=fixture(t),detail=await f.lookup(),plan=await f.prepare();delete f.data.order.order_detail.ext_info;assert.equal((await f.lookup()).platform.available,false);assert.equal((await f.lookup()).platform.snapshotHash,null);assert.equal((await f.save()).internal.version,1);await assert.rejects(f.api.prepare('chat-one',{orderId:f.data.order.order_id,text:'new',expectedPlatformHash:detail.platform.snapshotHash},f.support),e=>e.status===502);await assert.rejects(f.execute(plan),e=>e.status===502);
  f.data.order.order_detail.ext_info={merchant_notes:45};assert.equal((await f.lookup()).platform.available,false);f.data.order.order_detail.ext_info={merchant_notes:'safe',merchant_notes_tag_color:8};assert.equal((await f.lookup()).platform.available,false);f.data.order.order_detail.ext_info={};assert.equal((await f.lookup()).platform.text,'');assert.equal((await f.lookup()).platform.available,false);
  f.data.order.order_detail.product_infos=null;await assert.rejects(f.save('invalid response',1),e=>e.status===502);assert.equal(f.db.prepare('SELECT text FROM order_notes').get().text,'内部处理记录');assert.equal(f.db.prepare('SELECT COUNT(*) n FROM order_note_history').get().n,1);assert.equal(f.writes.length,0);
});

test('an accepted update with old readback text stays submitted, locked and idempotent until a later exact lookup verifies it',async t=>{
  const f=fixture(t,{applyWrites:false}),plan=await f.prepare('退回裤子缺少腰带，请核实');
  const result=await f.execute(plan);
  assert.equal(result.state,'submitted');assert.equal(result.result.submission,'accepted');assert.equal(result.result.verification,'mismatch');assert.ok(result.result.checkedAt);assert.equal(result.result.verifiedAt,undefined);assert.match(result.result.message,/不代表仓库已读取/);
  assert.deepEqual(f.calls.slice(-3).map(call=>call.path),['order/get','order/merchantnotes/update','order/get']);
  assert.equal((await f.execute(plan)).state,'submitted');await assert.rejects(f.prepare('不能重复覆盖'),error=>error.status===409);assert.equal(f.writes.length,1);
  const pending=await f.lookup();assert.equal(pending.plans[0].state,'submitted');assert.equal(pending.history[0].state,'submitted');assert.equal(pending.platform.text,plan.previousText);
  const restarted=createOrderNotes(f.args);assert.equal(restarted.list('chat-one',f.support).plans[0].state,'submitted');
  f.data.order.order_detail.ext_info.merchant_notes=plan.text;
  const verified=await restarted.lookup('chat-one',{orderId:plan.orderId},f.support);assert.equal(verified.plans[0].state,'reconciled');assert.equal(verified.plans[0].result.verification,'matched');assert.ok(verified.plans[0].result.verifiedAt);assert.equal(verified.history[0].state,'reconciled');
  assert.equal((await f.execute(plan)).state,'reconciled');assert.equal(f.writes.length,1);assert.equal((await f.prepare('下一次备注')).state,'prepared');
});

test('accepted update followed by read failure is submitted without leaking errors, and a read-only retry recovers it',async t=>{
  const f=fixture(t),plan=await f.prepare();
  f.onWrite(()=>f.onRead(()=>{throw Error('PRIVATE-provider-read-token');}));
  const result=await f.execute(plan);assert.equal(result.state,'submitted');assert.equal(result.result.submission,'accepted');assert.equal(result.result.verification,'unavailable');assert.equal(JSON.stringify(result).includes('PRIVATE-'),false);
  assert.equal((await f.execute(plan)).state,'submitted');assert.equal(f.writes.length,1);assert.equal(f.api.list('chat-one',f.support).plans[0].state,'submitted');
  await assert.rejects(f.lookup(),/PRIVATE-provider/);assert.equal(f.db.prepare('SELECT state FROM order_note_plans WHERE id=?').get(plan.id).state,'submitted');
  f.onRead(null);const verified=await f.lookup();assert.equal(verified.plans[0].state,'reconciled');assert.equal(verified.plans[0].result.verification,'matched');assert.equal(f.writes.length,1);
});

test('a missing or null merchant_notes field is unknown, while an explicitly returned empty string can verify an intentional clear',async t=>{
  const f=fixture(t,{applyWrites:false}),plan=await f.prepare('');
  f.onWrite(()=>{delete f.data.order.order_detail.ext_info.merchant_notes;});
  const result=await f.execute(plan);assert.equal(result.state,'submitted');assert.equal(result.result.verification,'unavailable');
  for(const ext of [{},{merchant_notes:null},{merchant_notes:undefined}]){
    f.data.order.order_detail.ext_info=ext;const detail=await f.lookup();assert.equal(detail.platform.available,false);assert.equal(detail.platform.snapshotHash,null);assert.equal(detail.plans[0].state,'submitted');
    await assert.rejects(f.api.prepare('chat-one',{orderId:plan.orderId,text:'新备注',expectedPlatformHash:'0'.repeat(64)},f.support),error=>error.status===502);
  }
  f.data.order.order_detail.ext_info={merchant_notes:''};const clear=await f.lookup();assert.equal(clear.platform.available,true);assert.equal(clear.platform.text,'');assert.equal(clear.plans[0].state,'reconciled');assert.equal(clear.plans[0].result.verification,'matched');assert.equal(f.writes.length,1);
});

test('legacy saved acknowledgements lacking readback proof are displayed and locked as submitted, then recover by exact lookup',async t=>{
  const f=fixture(t,{applyWrites:false}),plan=await f.prepare();await f.execute(plan);
  f.db.prepare("UPDATE order_note_plans SET state='saved',result=? WHERE id=?").run(JSON.stringify({message:'微信小店已确认保存商家备注；请刷新核对当前内容。'}),plan.id);
  f.db.prepare("UPDATE order_note_history SET state='saved' WHERE plan_id=?").run(plan.id);
  const pending=await f.lookup();assert.equal(pending.plans[0].state,'submitted');assert.equal(pending.plans[0].result.verification,'unavailable');assert.equal(pending.history[0].state,'submitted');
  assert.equal((await f.execute(plan)).state,'submitted');await assert.rejects(f.prepare('不能重提历史请求'),error=>error.status===409);assert.equal(f.writes.length,1);
  f.data.order.order_detail.ext_info.merchant_notes=plan.text;assert.equal((await f.lookup()).plans[0].state,'reconciled');assert.equal(f.writes.length,1);
});

test('post-update readback still checks order ownership and late assignment changes without losing the submitted audit',async t=>{
  const wrongBuyer=fixture(t),plan=await wrongBuyer.prepare();wrongBuyer.onWrite(()=>{wrongBuyer.data.order.openid='PRIVATE-other-buyer';});
  const result=await wrongBuyer.execute(plan);assert.equal(result.state,'submitted');assert.equal(result.result.verification,'unavailable');assert.equal(JSON.stringify(result).includes('PRIVATE-'),false);assert.equal(wrongBuyer.writes.length,1);
  const reassigned=fixture(t),otherPlan=await reassigned.prepare();reassigned.onWrite(()=>reassigned.onRead(()=>reassigned.assign('other')));
  await assert.rejects(reassigned.execute(otherPlan),error=>error.status===409);assert.equal(reassigned.db.prepare('SELECT state FROM order_note_plans WHERE id=?').get(otherPlan.id).state,'submitted');assert.equal(reassigned.db.prepare('SELECT state FROM order_note_history WHERE plan_id=?').get(otherPlan.id).state,'submitted');assert.equal(reassigned.writes.length,1);
});

test('concurrent read-only reconciliation cannot be overwritten by an older post-update readback',async t=>{
  const f=fixture(t,{applyWrites:false}),plan=await f.prepare(),entered=deferred(),release=deferred();let first=true;
  f.onWrite(()=>f.onRead(async()=>{if(!first)return;first=false;entered.resolve();await release.promise;f.data.order.order_detail.ext_info.merchant_notes=plan.previousText;}));
  const executing=f.execute(plan);await entered.promise;
  assert.equal(f.api.list('chat-one',f.support).plans[0].state,'submitted');f.data.order.order_detail.ext_info.merchant_notes=plan.text;
  const verified=await f.lookup();assert.equal(verified.plans[0].state,'reconciled');release.resolve();
  const result=await executing;assert.equal(result.state,'reconciled');assert.equal(result.result.verification,'matched');assert.equal(f.writes.length,1);assert.equal(f.db.prepare('SELECT state FROM order_note_history WHERE plan_id=?').get(plan.id).state,'reconciled');
});
