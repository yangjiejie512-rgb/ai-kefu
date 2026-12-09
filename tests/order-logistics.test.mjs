import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {createAccessControl} from '../server/access.mjs';
import {createOrderLogistics} from '../server/order-logistics.mjs';

function fixture(t){
  const db=openStore(':memory:');createAccessControl(db);
  for(const [user,role] of [['owner','owner'],['support','support']])db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run(user,user,user,role,'synthetic-unused-hash',0,now(),now());
  for(const cid of ['chat-one','chat-two'])db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run(cid,'测试买家',null,'seat-presale','ai',0,now());
  for(const account of ['shop-one','shop-two'])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(account,'wechat',account,'','',now(),now());
  for(const cid of ['chat-one','chat-two'])db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run(cid,'shop-one');
  db.exec(`CREATE TABLE wechat_callbacks(account_id TEXT,fingerprint TEXT,payload TEXT,status TEXT,received_at TEXT,PRIMARY KEY(account_id,fingerprint));
    CREATE TABLE order_note_links(account_id TEXT,order_id TEXT,buyer_open_id TEXT,conversation_id TEXT,verified_at TEXT);`);
  let currentMember=true,onCall=null,counter=0;
  const data={buyer:{account_id:'shop-one',open_id:'buyer-one'},order:{order_id:'3700000000000000001',openid:'buyer-one',status:20,create_time:1795400000,order_detail:{pay_info:{pay_time:1795400100},product_infos:[{product_id:'20001',sku_id:'30001',title:'蓝色外套',sku_cnt:2,sku_attrs:[{attr_key:'颜色',attr_value:'蓝色'},{attr_key:'尺码',attr_value:'L'}]}],delivery_info:{deliver_method:0,delivery_product_info:[],address_info:{user_name:'PRIVATE-NAME',tel_number:'PRIVATE-PHONE',detail_info:'PRIVATE-ADDRESS'},ewaybill_order_code:'PRIVATE-ORDER-KEY'},ext_info:{merchant_notes:'PRIVATE-NOTES'}}},waybills:new Map(),error:null};
  const calls=[];
  async function platformCall(account,path,payload){
    calls.push({account,path,payload:structuredClone(payload)});if(onCall)await onCall(path,payload);
    if(data.error&&path!=='order/get')throw data.error;
    if(path==='order/get')return {errcode:0,order:structuredClone(data.order)};
    if(path==='logistics/ewaybill/biz/order/get')return {errcode:0,order_info:structuredClone(data.waybills.get(payload.ewaybill_order_id))};
    throw new Error('Unexpected platform path');
  }
  const api=createOrderLogistics({db,platformCall,getBuyer:()=>structuredClone(data.buyer),isMember:()=>currentMember,clock:()=>1_800_000_000_000});
  const owner={id:'owner'},support={id:'support'};
  const lookup=(input={orderId:data.order.order_id},actor=support)=>api.lookup('chat-one',input,actor);
  function callback(info,{account='shop-one',status='processed',event='ewaybill_push_path'}={}){db.prepare('INSERT INTO wechat_callbacks VALUES (?,?,?,?,?)').run(account,'fingerprint-'+(++counter),JSON.stringify({Event:event,waybill_info:info}),status,now());}
  function shipment(waybillId='SF111111',extra={}){return {waybill_id:waybillId,delivery_id:'SF',delivery_time:1795400200,product_infos:[{product_id:'20001',sku_id:'30001',product_cnt:1}],...extra};}
  function waybillResponse(ewaybillId='44001',waybillId='SF111111',paths=[]){const result={ewaybill_order_id:ewaybillId,waybill_id:waybillId,delivery_id:'SF',ec_order_list:[{ec_order_id:data.order.order_id}],path_info:paths,sender:{name:'PRIVATE-SENDER',mobile:'PRIVATE-SENDER-PHONE'},receiver:{address:'PRIVATE-RECEIVER-ADDRESS'},ewaybill_acct_id:'PRIVATE-MONTHLY-ACCOUNT'};data.waybills.set(ewaybillId,result);return result;}
  t.after(()=>db.close());return {db,api,data,calls,owner,support,lookup,callback,shipment,waybillResponse,onCall:fn=>{onCall=fn;},membership:value=>{currentMember=value;}};
}

test('unshipped orders expose exact status, product specifications and verified times without order PII',async t=>{
  const f=fixture(t),before=f.db.prepare('SELECT total_changes() n').get().n,result=await f.lookup();
  assert.equal(result.order.id,'3700000000000000001');assert.equal(result.order.shippingState,'unshipped');assert.match(result.order.shippingLabel,/尚未发货/);
  assert.equal(result.order.products[0].sku,'颜色：蓝色；尺码：L');assert.equal(result.order.products[0].count,2);assert.equal(result.order.createdAt,'2026-11-23T02:13:20.000Z');
  assert.equal(result.order.paidAt,'2026-11-23T02:15:00.000Z');assert.equal(result.order.shipDoneAt,null);assert.equal(result.checkedAt,'2027-01-15T08:00:00.000Z');assert.deepEqual(result.packages,[]);
  assert.equal(JSON.stringify(result).includes('PRIVATE-'),false);assert.equal(JSON.stringify(result).includes('buyer-one'),false);assert.equal(f.db.prepare('SELECT total_changes() n').get().n,before);
  assert.deepEqual(f.calls,[{account:'shop-one',path:'order/get',payload:{order_id:'3700000000000000001'}}]);
});

test('partial multi-package dispatch keeps goods, quantities and courier collection separate',async t=>{
  const f=fixture(t);f.data.order.status=21;f.data.order.order_detail.delivery_info.delivery_product_info=[f.shipment(),f.shipment('YT222222',{delivery_id:'YTO',delivery_time:1795400300})];
  const result=await f.lookup();assert.equal(result.order.shippingState,'partial');assert.equal(result.packages.length,2);assert.equal(result.packages[0].deliveryName,'顺丰速运');assert.equal(result.packages[1].deliveryName,'圆通速递');
  assert.equal(result.packages[0].products[0].title,'蓝色外套');assert.equal(result.packages[0].products[0].count,1);assert.equal(result.packages[0].products[0].sku,'颜色：蓝色；尺码：L');
  for(const p of result.packages){assert.equal(p.trace.available,false);assert.equal(p.trace.status,null);assert.equal(p.trace.source,'none');assert.match(p.trace.message,/不能据此认定.*已揽收/);}
});

test('a waybill alone never upgrades an unshipped or unknown order to collected or delivered',async t=>{
  const f=fixture(t);f.data.order.order_detail.delivery_info.delivery_product_info=[f.shipment('SF111111',{delivery_time:0})];
  let result=await f.lookup();assert.equal(result.order.shippingState,'unshipped');assert.equal(result.packages[0].trace.status,null);
  f.data.order.status=987;result=await f.lookup();assert.equal(result.order.shippingState,'unknown');assert.match(result.order.shippingLabel,/不代表快递已揽收/);
  f.data.order.order_detail.delivery_info.ship_done_time=1795400800;result=await f.lookup();assert.equal(result.order.shippingState,'shipped');assert.equal(result.packages[0].trace.available,false);
});

test('completed and cancelled orders never infer a courier signature',async t=>{
  const f=fixture(t);f.data.order.status=100;f.data.order.order_detail.ext_info.confirm_receipt_time=1795500000;
  let result=await f.lookup();assert.equal(result.order.shippingState,'completed');assert.match(result.order.shippingLabel,/实际签收以物流轨迹为准/);assert.match(result.warnings.join(' '),/系统自动确认/);assert.equal(result.packages.length,0);
  for(const status of [200,250]){f.data.order.status=status;result=await f.lookup();assert.equal(result.order.shippingState,'cancelled');assert.match(result.order.shippingLabel,/如有包裹/);}
});

test('virtual and unpaid orders show their actual delivery requirement',async t=>{
  const f=fixture(t);for(const method of [1,3]){f.data.order.order_detail.delivery_info.deliver_method=method;assert.equal((await f.lookup()).order.shippingState,'virtual');}
  f.data.order.status=10;f.data.order.order_detail.delivery_info.deliver_method=0;assert.equal((await f.lookup()).order.shippingState,'unpaid');
});

test('only processed notifications of the same shop and exact verified waybill become trace nodes',async t=>{
  const f=fixture(t);f.data.order.status=30;f.data.order.order_detail.delivery_info.delivery_product_info=[f.shipment()];
  f.callback({waybill_id:'SF111111',update_time:1795400300,status:1,desc:'快递员已揽收'});
  f.callback({waybill_id:'SF111111',update_time:1795400500,status:2,desc:'已到达分拨中心'});
  f.callback({waybill_id:'SF111111',update_time:1795400300,status:1,desc:'快递员已揽收'});
  for(const options of [{account:'shop-two'},{status:'received'},{event:'unrelated-event'}])f.callback({waybill_id:'SF111111',update_time:1795400900,status:5,desc:'PRIVATE-WRONG-TRACE'},options);
  f.callback({waybill_id:'SF111111-extra',update_time:1795400900,status:5,desc:'PRIVATE-PREFIX-TRACE'});
  f.db.prepare('INSERT INTO wechat_callbacks VALUES (?,?,?,?,?)').run('shop-one','malformed','{broken','processed',now());
  const result=await f.lookup(),trace=result.packages[0].trace;assert.equal(trace.source,'callback');assert.equal(trace.status,2);assert.equal(trace.statusLabel,'运输中');assert.equal(trace.events.length,2);assert.equal(trace.events[0].description,'已到达分拨中心');assert.match(trace.message,/可能不是完整历史/);assert.equal(JSON.stringify(result).includes('PRIVATE-'),false);
});

test('an authorized electronic-waybill query merges detailed nodes with callbacks and strips private provider fields',async t=>{
  const f=fixture(t);f.data.order.status=30;f.data.order.order_detail.delivery_info.delivery_product_info=[f.shipment()];
  f.callback({waybill_id:'SF111111',ewaybill_order_id:'44001',update_time:1795400300,status:1,desc:'已揽收'});
  f.waybillResponse('44001','SF111111',[{update_time:1795400300,status:1,desc:'已揽收'},{update_time:1795400900,status:5,desc:'收件人已签收'},{update_time:1795400600,status:3,desc:'正在派送'}]);
  const result=await f.lookup(),trace=result.packages[0].trace;assert.equal(trace.status,5);assert.equal(trace.statusLabel,'已签收');assert.equal(trace.source,'mixed');assert.equal(trace.events.length,3);assert.equal(trace.events[0].description,'收件人已签收');assert.equal(JSON.stringify(result).includes('PRIVATE-'),false);
  assert.deepEqual(f.calls[1],{account:'shop-one',path:'logistics/ewaybill/biz/order/get',payload:{ewaybill_order_id:'44001'}});
});

test('a provider failure keeps known callback history while clearly marking full-trace unavailability',async t=>{
  const f=fixture(t);f.data.order.status=30;f.data.order.order_detail.delivery_info.delivery_product_info=[f.shipment()];f.data.error=new Error('PRIVATE-TOKEN-NETWORK-ERROR');
  f.callback({waybill_id:'SF111111',ewaybill_order_id:44001,update_time:1795400300,status:1,desc:'已揽收'});
  const result=await f.lookup(),trace=result.packages[0].trace;assert.equal(trace.source,'callback');assert.equal(trace.available,true);assert.equal(trace.status,1);assert.match(trace.message,/完整轨迹暂时无法核实/);assert.equal(JSON.stringify(result).includes('PRIVATE-'),false);
});

test('unsafe electronic-waybill numbers are never rounded into a query and valid decimal strings stay exact',async t=>{
  const f=fixture(t);f.data.order.order_detail.delivery_info.delivery_product_info=[f.shipment()];f.callback({waybill_id:'SF111111',ewaybill_order_id:9007199254740992,update_time:1795400300,status:1,desc:'已揽收'});
  assert.equal((await f.lookup()).packages[0].trace.source,'callback');assert.equal(f.calls.length,1);
  f.callback({waybill_id:'SF111111',ewaybill_order_id:'12345678901234567890',update_time:1795400600,status:2,desc:'运输中'});f.waybillResponse('12345678901234567890','SF111111',[]);
  await f.lookup();assert.equal(f.calls.at(-1).payload.ewaybill_order_id,'12345678901234567890');
});

test('lookups reject wrong buyer, wrong response order and unsafe or malformed request identifiers',async t=>{
  const f=fixture(t);for(const input of [null,{}, {orderId:9007199254740992},{orderId:'10001 OR 1=1'},{orderId:{}},{orderId:' 3700000000000000001 '}])await assert.rejects(f.lookup(input),e=>e.status===400);
  assert.equal(f.calls.length,0);f.data.order.openid='another-buyer';await assert.rejects(f.lookup(),e=>e.status===403&&e.isAccessError);f.data.order.openid='buyer-one';
  f.data.order.order_id='99999';await assert.rejects(f.lookup({orderId:'3700000000000000001'}),e=>e.status===502);
  f.data.order.order_id=9007199254740992;await assert.rejects(f.lookup({orderId:'9007199254740992'}),e=>e.status===502);
});

test('gift order ownership may use the verified giver identity',async t=>{
  const f=fixture(t);f.data.order.openid='gift-receiver';f.data.order.present_giver_openid='buyer-one';assert.equal((await f.lookup()).order.id,'3700000000000000001');
});

test('current membership, stored role and disabled state guard read-only list and lookup',async t=>{
  const f=fixture(t);assert.throws(()=>f.api.list('chat-one',{id:'missing',role:'owner'}),e=>e.status===401);await assert.rejects(f.lookup(undefined,{id:'missing',role:'owner'}),e=>e.status===401);
  f.db.prepare("UPDATE access_users SET disabled=1 WHERE id='support'").run();assert.throws(()=>f.api.list('chat-one',f.support),e=>e.status===401);f.db.prepare("UPDATE access_users SET disabled=0 WHERE id='support'").run();
  f.membership(false);await assert.rejects(f.lookup(),e=>e.status===401);assert.equal(f.calls.length,0);
});

test('authorization and buyer or shop context are rechecked after asynchronous order queries',async t=>{
  for(const mutate of [f=>f.membership(false),f=>f.db.prepare("UPDATE access_users SET disabled=1 WHERE id='support'").run(),f=>{f.data.buyer.account_id='shop-two';},f=>{f.data.buyer.open_id='other-buyer';},f=>f.db.exec("DELETE FROM conversation_accounts WHERE conversation_id='chat-one';DELETE FROM conversations WHERE id='chat-one'")]){
    const f=fixture(t);f.onCall(()=>mutate(f));await assert.rejects(f.lookup(),e=>[401,404,409].includes(e.status));assert.equal(f.calls.length,1);
  }
});

test('authorization and context are also rechecked after full-trace requests fail or succeed',async t=>{
  for(const throws of [false,true])for(const mutate of [f=>f.membership(false),f=>{f.data.buyer.account_id='shop-two';},f=>{f.data.buyer.open_id='other-buyer';}]){
    const f=fixture(t);f.data.order.order_detail.delivery_info.delivery_product_info=[f.shipment()];f.callback({waybill_id:'SF111111',ewaybill_order_id:'44001',update_time:1795400300,status:1,desc:'已揽收'});f.waybillResponse();
    f.onCall(path=>{if(path==='logistics/ewaybill/biz/order/get'){mutate(f);if(throws)throw new Error('network');}});
    await assert.rejects(f.lookup(),e=>[401,409].includes(e.status));
  }
});

test('list isolates conversation cards and previously verified buyer links without treating them as authority',async t=>{
  const f=fixture(t),add=(cid,oid,meta={})=>f.db.prepare('INSERT INTO messages(id,conversation_id,role,body,meta,created_at) VALUES (?,?,?,?,?,?)').run(cid+'-'+oid,cid,'buyer','订单',JSON.stringify({orderCard:{id:oid},...meta}),now());
  add('chat-one','11111');add('chat-one',9007199254740992);add('chat-two','22222');
  for(const [account,buyer,oid] of [['shop-one','buyer-one','33333'],['shop-two','buyer-one','44444'],['shop-one','wrong-buyer','55555']])f.db.prepare('INSERT INTO order_note_links VALUES (?,?,?,?,?)').run(account,oid,buyer,'chat-two',now());
  const before=f.db.prepare('SELECT total_changes() n').get().n;
  assert.deepEqual(f.api.list('chat-one',f.support),{available:true,orders:[{id:'33333'},{id:'11111'}]});assert.equal(f.db.prepare('SELECT total_changes() n').get().n,before);assert.equal(f.calls.length,0);
  f.data.order.order_id='11111';f.data.order.openid='another-buyer';await assert.rejects(f.lookup({orderId:'11111'}),e=>e.status===403);
});

test('missing or malformed package data stays explicit rather than inventing an undelivered result',async t=>{
  const f=fixture(t);f.data.order.status=30;delete f.data.order.order_detail.delivery_info;
  let result=await f.lookup();assert.equal(result.order.shippingState,'shipped');assert.match(result.warnings.join(' '),/未返回.*配送信息/);assert.match(result.warnings.join(' '),/未返回包裹/);
  f.data.order.order_detail.delivery_info={delivery_product_info:{waybill_id:'SF111111'}};result=await f.lookup();assert.equal(result.packages.length,0);assert.match(result.warnings.join(' '),/包裹列表格式/);
  f.data.order.order_detail.delivery_info={delivery_product_info:[f.shipment('bad\nwaybill',{delivery_id:'UNKNOWN',delivery_time:-1})]};result=await f.lookup();assert.equal(result.packages[0].waybillId,'');assert.equal(result.packages[0].shippedAt,null);assert.equal(result.packages[0].deliveryName,'快递公司待核实');assert.equal(result.packages[0].trace.available,false);
});

test('older databases without optional callback and note tables still support verified live order queries',async t=>{
  const f=fixture(t);f.db.exec('DROP TABLE wechat_callbacks;DROP TABLE order_note_links');assert.deepEqual(f.api.list('chat-one',f.owner),{available:true,orders:[]});assert.equal((await f.lookup()).order.shippingState,'unshipped');
});

test('duplicate package rows share one platform trace query and preserve the individual package contents',async t=>{
  const f=fixture(t);f.data.order.status=21;f.data.order.order_detail.delivery_info.delivery_product_info=[f.shipment(),f.shipment()];f.callback({waybill_id:'SF111111',ewaybill_order_id:'44001',update_time:1795400300,status:1,desc:'已揽收'});f.waybillResponse('44001','SF111111',[{update_time:1795400500,status:2,desc:'运输中'}]);
  const result=await f.lookup();assert.equal(result.packages.length,2);assert.equal(f.calls.filter(c=>c.path==='logistics/ewaybill/biz/order/get').length,1);assert.equal(result.packages[0].trace.events[0].status,2);assert.equal(result.packages[1].trace.events[0].status,2);
});

test('explicit waybill identity or order conflicts never expose that unverified timeline',async t=>{
  for(const mutate of [r=>{r.ewaybill_order_id='44002';},r=>{r.waybill_id='SF-WRONG';},r=>{r.delivery_id='ZTO';},r=>{r.ec_order_list=[{ec_order_id:'99999'}];}]){
    const f=fixture(t);f.data.order.order_detail.delivery_info.delivery_product_info=[f.shipment()];
    f.callback({waybill_id:'SF111111',ewaybill_order_id:'44001',update_time:1795400300,status:1,desc:'PRIVATE-AMBIGUOUS-CALLBACK'});
    const response=f.waybillResponse('44001','SF111111',[{update_time:1795400900,status:5,desc:'PRIVATE-WRONG-SIGNATURE'}]);mutate(response);
    const result=await f.lookup(),trace=result.packages[0].trace;assert.equal(trace.available,false);assert.equal(trace.source,'none');assert.equal(trace.status,null);assert.match(trace.message,/关联信息不一致/);assert.equal(JSON.stringify(result).includes('PRIVATE-'),false);
  }
});

test('multiple electronic-waybill identifiers for one waybill suppress ambiguous traces without guessing a match',async t=>{
  const f=fixture(t);f.data.order.order_detail.delivery_info.delivery_product_info=[f.shipment()];
  for(const ewaybillOrderId of ['44001','44002'])f.callback({waybill_id:'SF111111',ewaybill_order_id:ewaybillOrderId,update_time:1795400300,status:5,desc:'PRIVATE-AMBIGUOUS'});
  const result=await f.lookup();assert.equal(result.packages[0].trace.source,'none');assert.equal(result.packages[0].trace.available,false);assert.match(result.packages[0].trace.message,/多个电子面单/);assert.equal(f.calls.length,1);assert.equal(JSON.stringify(result).includes('PRIVATE-'),false);
});

test('an identifier-only callback can retrieve API-only traces while an unlinked response cannot authorize nodes',async t=>{
  const f=fixture(t);f.data.order.order_detail.delivery_info.delivery_product_info=[f.shipment()];f.callback({waybill_id:'SF111111',ewaybill_order_id:'44001'});
  const response=f.waybillResponse('44001','SF111111',[{update_time:1795400300,status:1,desc:'已揽收'}]);
  let result=await f.lookup();assert.equal(result.packages[0].trace.source,'api');assert.equal(result.packages[0].trace.status,1);
  response.ec_order_list=[{ec_order_id:3700000000000000001}];result=await f.lookup();assert.equal(result.packages[0].trace.source,'none');assert.equal(result.packages[0].trace.available,false);assert.match(result.packages[0].trace.message,/完整轨迹暂时无法核实/);
});

test('multi-package full-trace refresh runs at most two simultaneous official queries',async t=>{
  const f=fixture(t);let active=0,peak=0;f.data.order.order_detail.delivery_info.delivery_product_info=[];
  for(let i=0;i<6;i++){const waybill='SF'+(10000+i),ewaybillId=String(44000+i);f.data.order.order_detail.delivery_info.delivery_product_info.push(f.shipment(waybill));f.callback({waybill_id:waybill,ewaybill_order_id:ewaybillId});f.waybillResponse(ewaybillId,waybill,[{update_time:1795400300,status:2,desc:'运输中'}]);}
  f.onCall(async path=>{if(path==='order/get')return;active++;peak=Math.max(peak,active);await new Promise(resolve=>setTimeout(resolve,2));active--;});
  const result=await f.lookup();assert.equal(result.packages.length,6);assert.equal(peak,2);assert.equal(f.calls.length,7);assert.ok(result.packages.every(p=>p.trace.status===2));
});

test('conversation account mismatch fails closed before the platform is queried',async t=>{
  const f=fixture(t);f.db.prepare("UPDATE conversation_accounts SET account_id='shop-two' WHERE conversation_id='chat-one'").run();
  assert.throws(()=>f.api.list('chat-one',f.support),e=>e.status===409);await assert.rejects(f.lookup(),e=>e.status===409);assert.equal(f.calls.length,0);
  f.db.prepare("DELETE FROM conversation_accounts WHERE conversation_id='chat-one'").run();await assert.rejects(f.lookup(),e=>e.status===409);
  f.db.prepare("INSERT INTO conversation_accounts VALUES ('chat-one','shop-one')").run();assert.equal((await f.lookup()).order.id,'3700000000000000001');
});

test('a reused number across couriers cannot share unverified callback history on provider failure',async t=>{
  const f=fixture(t);f.data.order.status=21;f.data.order.order_detail.delivery_info.delivery_product_info=[f.shipment(),f.shipment('SF111111',{delivery_id:'ZTO'})];
  f.callback({waybill_id:'SF111111',ewaybill_order_id:'44001',update_time:1795400300,status:5,desc:'PRIVATE-COURIER-AMBIGUOUS'});f.data.error=new Error('network');
  const result=await f.lookup();assert.ok(result.packages.every(p=>!p.trace.available&&p.trace.source==='none'));assert.match(result.warnings.join(' '),/不同快递公司/);assert.equal(JSON.stringify(result).includes('PRIVATE-'),false);
});
