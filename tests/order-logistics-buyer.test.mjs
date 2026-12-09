import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {createAccessControl} from '../server/access.mjs';
import {createOrderLogistics} from '../server/order-logistics.mjs';

const oid='3700000000000000001';
function fixture(t){
  const db=openStore(':memory:',false);createAccessControl(db);
  for(const aid of ['shop','other-shop'])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(aid,'wechat',aid,'','',now(),now());
  for(const cid of ['chat','other-chat']){db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run(cid,'买家',null,'seat-presale','ai',0,now());db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run(cid,'shop');}
  db.exec(`CREATE TABLE wechat_buyers(account_id TEXT,open_id TEXT,conversation_id TEXT UNIQUE,last_buyer_time INTEGER,sent_count INTEGER);
    CREATE TABLE order_note_links(account_id TEXT,order_id TEXT,buyer_open_id TEXT,conversation_id TEXT,verified_at TEXT);
    CREATE TABLE wechat_callbacks(account_id TEXT,fingerprint TEXT,payload TEXT,status TEXT,received_at TEXT);`);
  db.prepare('INSERT INTO wechat_buyers VALUES (?,?,?,?,?)').run('shop','buyer','chat',1,0);
  db.prepare('INSERT INTO wechat_buyers VALUES (?,?,?,?,?)').run('shop','other-buyer','other-chat',1,0);
  const data={buyer:null,order:{order_id:oid,openid:'buyer',status:20,create_time:1795400000,order_detail:{product_infos:[{product_id:'100',sku_id:'200',title:'本店外套',sku_cnt:1}],pay_info:{pay_time:1795400100},delivery_info:{deliver_method:0,delivery_product_info:[],address_info:{tel_number:'PRIVATE-PHONE',detail_info:'PRIVATE-ADDRESS'}},ext_info:{merchant_notes:'PRIVATE-NOTES'}}},waybill:null,error:null,listResponse:null};
  const calls=[];let hook=null;
  const api=createOrderLogistics({db,getBuyer:cid=>data.buyer||db.prepare('SELECT * FROM wechat_buyers WHERE conversation_id=?').get(cid),isMember:()=>assert.fail('AI must not impersonate a staff member'),clock:()=>1_800_000_000_000,platformCall:async(aid,path,payload)=>{
    calls.push({aid,path,payload});if(hook)await hook(path,payload);if(data.error)throw data.error;
    if(path==='order/list/get')return data.listResponse?data.listResponse(payload,calls.filter(call=>call.path==='order/list/get').length):{errcode:0,order_id_list:[],has_more:false,next_key:''};
    return path==='order/get'?{errcode:0,order:structuredClone(data.order)}:{errcode:0,order_info:structuredClone(data.waybill)};
  }});
  const addCard=(cid,id,meta={})=>db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run(cid+'-'+String(id),cid,'buyer','订单',JSON.stringify({remote:true,msgType:'order_share',orderCard:{id},...meta}),now());
  const addLink=(account,buyer,id,verified=now())=>db.prepare('INSERT INTO order_note_links VALUES (?,?,?,?,?)').run(account,id,buyer,'other-chat',verified);
  const shipping=()=>{data.order.status=30;data.order.order_detail.delivery_info.delivery_product_info=[{waybill_id:'SF111',delivery_id:'SF',delivery_time:1795400300,product_infos:[{product_id:'100',sku_id:'200',product_cnt:1}]}];};
  const trace=()=>{shipping();db.prepare('INSERT INTO wechat_callbacks VALUES (?,?,?,?,?)').run('shop','trace',JSON.stringify({Event:'ewaybill_push_path',waybill_info:{waybill_id:'SF111',ewaybill_order_id:'44001',update_time:1795400300,status:1,desc:'已揽收'}}),'processed',now());data.waybill={ewaybill_order_id:'44001',waybill_id:'SF111',delivery_id:'SF',ec_order_list:[{ec_order_id:oid}],path_info:[{update_time:1795400400,status:2,desc:'已到转运中心'}],sender:{tel:'PRIVATE-SENDER'},receiver:{address:'PRIVATE-RECEIVER'}};};
  t.after(()=>db.close());return {db,api,data,calls,addCard,addLink,shipping,trace,hook:value=>{hook=value;},lookup:input=>api.lookupForBuyer('chat',input||{orderId:oid})};
}

test('buyer-scoped order queries work without creating or borrowing an owner login',async t=>{
  const f=fixture(t),before=f.db.prepare('SELECT total_changes() n').get().n,result=await f.lookup();
  assert.equal(result.order.id,oid);assert.equal(result.order.shippingState,'unshipped');assert.equal(result.order.createdAt,'2026-11-23T02:13:20.000Z');assert.equal(result.checkedAt,'2027-01-15T08:00:00.000Z');
  assert.equal(f.db.prepare('SELECT count(*) n FROM access_users').get().n,0);assert.equal(f.db.prepare('SELECT total_changes() n').get().n,before);assert.equal(JSON.stringify(result).includes('PRIVATE-'),false);assert.equal(JSON.stringify(result).includes('buyer'),false);
  assert.deepEqual(f.calls,[{aid:'shop',path:'order/get',payload:{order_id:oid}}]);
  assert.throws(()=>f.api.list('chat',{id:'fake-owner',role:'owner'}),error=>error.status===401);
});

test('AI candidates require current-conversation remote order cards or verified same-shop buyer links',t=>{
  const f=fixture(t);f.addCard('chat','11111');f.addCard('chat','22222',{remote:false});f.addCard('chat','33333',{msgType:'text'});f.addCard('other-chat','44444');f.addCard('chat',9007199254740992);
  f.addLink('shop','buyer','55555');f.addLink('other-shop','buyer','66666');f.addLink('shop','other-buyer','77777');f.addLink('shop','buyer','88888','not-verified');
  assert.deepEqual(f.api.listForBuyer('chat'),{available:true,orders:[{id:'55555'},{id:'11111'}]});assert.equal(f.calls.length,0);
});

test('missing order candidates stay empty and unsafe IDs never reach the platform',async t=>{
  const f=fixture(t);assert.deepEqual(f.api.listForBuyer('chat'),{available:true,orders:[]});
  for(const input of [{},{orderId:'bad'},{orderId:9007199254740992},{orderId:' '+oid}])await assert.rejects(f.lookup(input),error=>error.status===400);
  assert.equal(f.calls.length,0);
});

test('a candidate card is not ownership proof and gifts require the verified giver or receiver',async t=>{
  const f=fixture(t);f.addCard('chat',oid);f.data.order.openid='unrelated';
  await assert.rejects(f.lookup(),error=>error.status===403);f.data.order.present_giver_openid='buyer';assert.equal((await f.lookup()).order.id,oid);
  f.data.order.order_id='99999';await assert.rejects(f.lookup(),error=>error.status===502);
});

test('stored buyer/account bindings are mandatory even if getBuyer returns an apparently valid identity',async t=>{
  for(const mutate of [
    f=>f.db.prepare("DELETE FROM wechat_buyers WHERE conversation_id='chat'").run(),
    f=>f.db.prepare("UPDATE conversation_accounts SET account_id='other-shop' WHERE conversation_id='chat'").run(),
    f=>{f.data.buyer={account_id:'shop',open_id:'spoofed-buyer'};},
    f=>f.db.prepare("UPDATE channel_accounts SET platform='douyin' WHERE id='shop'").run(),
  ]){const f=fixture(t);mutate(f);assert.throws(()=>f.api.listForBuyer('chat'),error=>error.status===409);await assert.rejects(f.lookup(),error=>error.status===409);assert.equal(f.calls.length,0);}
});

test('order await success and rejection both recheck identity, conversation mode and version',async t=>{
  for(const reject of [false,true])for(const mutate of [
    f=>f.db.prepare("UPDATE wechat_buyers SET open_id='new-buyer' WHERE conversation_id='chat'").run(),
    f=>{f.db.prepare("UPDATE conversation_accounts SET account_id='other-shop' WHERE conversation_id='chat'").run();f.db.prepare("UPDATE wechat_buyers SET account_id='other-shop' WHERE conversation_id='chat'").run();},
    f=>f.db.prepare("UPDATE conversations SET mode='human' WHERE id='chat'").run(),
    f=>f.db.prepare("UPDATE conversations SET version=version+1 WHERE id='chat'").run(),
    f=>{f.db.prepare("DELETE FROM wechat_buyers WHERE conversation_id='chat'").run();f.db.prepare("DELETE FROM conversation_accounts WHERE conversation_id='chat'").run();f.db.prepare("DELETE FROM conversations WHERE id='chat'").run();},
  ]){
    const f=fixture(t);f.hook(()=>{mutate(f);if(reject)throw new Error('PRIVATE-UPSTREAM-ERROR');});
    await assert.rejects(f.lookup(),error=>[404,409].includes(error.status)&&!/PRIVATE/.test(error.message));assert.equal(f.calls.length,1);
  }
});

test('waybill awaits also fail closed on buyer changes after success or failure',async t=>{
  for(const reject of [false,true]){const f=fixture(t);f.trace();f.hook(path=>{if(path!=='order/get'){f.db.prepare("UPDATE wechat_buyers SET open_id='new-buyer' WHERE conversation_id='chat'").run();if(reject)throw new Error('PRIVATE-UPSTREAM-ERROR');}});await assert.rejects(f.lookup(),error=>error.status===409);assert.equal(f.calls.length,2);}
});

test('AI shipping projections keep dispatch, courier scans and merchant completion distinct',async t=>{
  const f=fixture(t);f.shipping();let result=await f.lookup();assert.equal(result.order.shippingState,'shipped');assert.equal(result.packages[0].trace.available,false);assert.equal(result.packages[0].trace.status,null);assert.match(result.order.shippingLabel,/揽收及签收以物流轨迹为准/);
  f.data.order.status=100;result=await f.lookup();assert.equal(result.order.shippingState,'completed');assert.match(result.warnings.join(' '),/不能替代.*签收/);assert.equal(result.packages[0].trace.status,null);
  f.trace();result=await f.lookup();assert.equal(result.packages[0].trace.status,2);assert.equal(result.packages[0].trace.source,'mixed');assert.equal(result.packages[0].trace.updatedAt,'2026-11-23T02:20:00.000Z');assert.equal(JSON.stringify(result).includes('PRIVATE-'),false);
});

test('mismatched electronic-waybill order links cannot expose unrelated delivery nodes',async t=>{
  const f=fixture(t);f.trace();f.data.waybill.ec_order_list=[{ec_order_id:'99999'}];f.data.waybill.path_info=[{update_time:1795400400,status:5,desc:'PRIVATE-WRONG-ORDER'}];
  const result=await f.lookup();assert.equal(result.packages[0].trace.available,false);assert.match(result.warnings.join(' '),/关联信息不一致/);assert.equal(JSON.stringify(result).includes('PRIVATE-'),false);
});

test('automatic buyer order discovery searches the configured recent range with openid on every request',async t=>{
  const f=fixture(t);f.data.listResponse=()=>({errcode:0,order_id_list:[oid],has_more:false,next_key:''});
  const result=await f.api.findOrdersForBuyer('chat');assert.deepEqual(result.candidates,[{id:oid}]);assert.equal(result.lookbackDays,28);assert.equal(result.searchComplete,true);assert.equal(result.truncated,false);
  assert.ok(f.calls.length>=4&&f.calls.length<=8);const ranges=f.calls.map(call=>call.payload.create_time_range);
  assert.equal(ranges[0].end_time,1_800_000_000);assert.equal(ranges.at(-1).start_time,1_800_000_000-28*86400);
  for(const call of f.calls){assert.equal(call.path,'order/list/get');assert.equal(call.aid,'shop');assert.equal(call.payload.openid,'buyer');assert.equal(call.payload.page_size,20);assert.equal(call.payload.next_key,'');assert.ok(call.payload.create_time_range.end_time-call.payload.create_time_range.start_time<7*86400);}
  assert.equal(f.calls.some(call=>call.path==='order/get'),false);
});

test('candidate pages retain the exact range and buyer, deduplicate local cards and require final ownership lookup',async t=>{
  const f=fixture(t);f.addCard('chat',oid);
  f.data.listResponse=payload=>payload.next_key?{errcode:0,order_id_list:[oid,'22222'],has_more:false,next_key:''}:{errcode:0,order_id_list:[oid],has_more:true,next_key:'page-2'};
  const result=await f.api.findOrdersForBuyer('chat',{lookbackDays:1});assert.deepEqual(result.candidates,[{id:oid},{id:'22222'}]);assert.equal(result.searchComplete,true);assert.equal(f.calls.length,2);
  assert.deepEqual(f.calls[0].payload.create_time_range,f.calls[1].payload.create_time_range);assert.equal(f.calls[1].payload.next_key,'page-2');assert.equal(f.calls[1].payload.openid,'buyer');
  f.data.order.openid='unrelated';await assert.rejects(f.api.lookupForBuyer('chat',{orderId:oid}),error=>error.status===403);
});

test('automatic candidate and request budgets report an incomplete search instead of choosing an arbitrary order',async t=>{
  const f=fixture(t);f.data.listResponse=()=>({errcode:0,order_id_list:Array.from({length:20},(_,index)=>String(index+1)),has_more:true,next_key:'more'});
  const limited=await f.api.findOrdersForBuyer('chat');assert.equal(limited.candidates.length,5);assert.equal(limited.searchComplete,false);assert.equal(limited.truncated,true);assert.equal(f.calls.length,1);
  f.calls.length=0;f.data.listResponse=(_payload,index)=>({errcode:0,order_id_list:[],has_more:true,next_key:'cursor-'+index});
  const pages=await f.api.findOrdersForBuyer('chat');assert.equal(f.calls.length,8);assert.equal(pages.searchComplete,false);assert.equal(pages.truncated,true);assert.ok(pages.warnings.length);
});

test('permission or network failure never retries without the buyer filter and preserves local candidates as incomplete',async t=>{
  const f=fixture(t);f.addCard('chat',oid);f.data.error=new Error('PRIVATE-APPSECRET');
  const result=await f.api.findOrdersForBuyer('chat');assert.deepEqual(result.candidates,[{id:oid}]);assert.equal(result.searchComplete,false);assert.equal(result.truncated,true);assert.equal(f.calls.length,1);assert.equal(f.calls[0].payload.openid,'buyer');assert.equal(JSON.stringify(result).includes('PRIVATE-'),false);
});

test('invalid pagination and unsafe list IDs cannot appear as a complete order search',async t=>{
  for(const listResponse of [()=>({errcode:0,order_id_list:[9007199254740992],has_more:false,next_key:''}),()=>({errcode:0,order_id_list:[oid],has_more:true,next_key:''}),()=>({errcode:0,order_id_list:[oid],has_more:'false',next_key:''}),()=>({errcode:0,order_id_list:{order_id:oid},has_more:false,next_key:''})]){
    const f=fixture(t);f.data.listResponse=listResponse;const result=await f.api.findOrdersForBuyer('chat');assert.equal(result.searchComplete,false);assert.equal(result.truncated,true);assert.ok(result.warnings.length);
  }
});

test('automatic discovery rechecks stored context after list awaits and before following pagination',async t=>{
  for(const reject of [false,true]){
    const f=fixture(t);f.data.listResponse=()=>({errcode:0,order_id_list:[oid],has_more:true,next_key:'next'});
    f.hook(path=>{if(path==='order/list/get'){f.db.prepare("UPDATE wechat_buyers SET open_id='changed' WHERE conversation_id='chat'").run();if(reject)throw new Error('network');}});
    await assert.rejects(f.api.findOrdersForBuyer('chat'),error=>error.status===409);assert.equal(f.calls.length,1);
  }
});

test('a complete empty recent search makes no claim that the buyer has no older orders',async t=>{
  const f=fixture(t),result=await f.api.findOrdersForBuyer('chat',{lookbackDays:1});assert.equal(result.searchComplete,true);assert.equal(result.truncated,false);assert.deepEqual(result.candidates,[]);assert.equal(result.lookbackDays,1);assert.equal(f.calls.length,1);
  for(const input of [null,{lookbackDays:0},{lookbackDays:91},{maxCandidates:0},{maxCandidates:21}])await assert.rejects(f.api.findOrdersForBuyer('chat',input),error=>error.status===400);
});

test('buyer discovery works without a shared card and exposes only verified minimal summaries',async t=>{
  const f=fixture(t),before=f.db.prepare('SELECT total_changes() n').get().n;
  f.data.listResponse=()=>({errcode:0,order_id_list:[oid],has_more:false,next_key:''});
  const result=await f.api.discoverForBuyer('chat');
  assert.equal(result.searchComplete,true);assert.equal(result.truncated,false);assert.equal(result.accountId,'shop');
  assert.deepEqual(result.orders,[{id:oid,createdAt:'2026-11-23T02:13:20.000Z',status:20,statusLabel:'待发货',products:[{productId:'100',skuId:'200',title:'本店外套',sku:'',count:1}]}]);
  assert.equal(f.db.prepare('SELECT total_changes() n').get().n,before);
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE-|openid|open_id|paidCents|merchant_notes/);
  assert.equal(f.calls.filter(call=>call.path==='order/get').length,1);
  for(const call of f.calls.filter(call=>call.path==='order/list/get'))assert.equal(call.payload.openid,'buyer');
});

test('a discovered foreign order never exposes its ID or details and cannot make the search complete',async t=>{
  const f=fixture(t),foreign='3700000000000000002',original=structuredClone(f.data.order);
  f.data.listResponse=()=>({errcode:0,order_id_list:[oid,foreign],has_more:false,next_key:''});
  f.hook((path,payload)=>{if(path==='order/get')f.data.order=payload.order_id===oid?original:{...original,order_id:foreign,openid:'other-buyer',order_detail:{product_infos:[{title:'PRIVATE-FOREIGN'}]}};});
  const result=await f.api.discoverForBuyer('chat');
  assert.deepEqual(result.orders.map(order=>order.id),[oid]);assert.equal(result.searchComplete,false);assert.equal(result.truncated,true);
  assert.doesNotMatch(JSON.stringify(result),new RegExp(foreign+'|PRIVATE-|other-buyer'));assert.ok(result.warnings.length);
});

test('a ninety-day search completes all bounded windows and historical cards cannot prevent live discovery',async t=>{
  const f=fixture(t);for(let index=0;index<8;index++)f.addCard('chat',String(37000+index));
  const result=await f.api.discoverForBuyer('chat',{lookbackDays:90});
  assert.equal(result.searchComplete,true);assert.deepEqual(result.orders,[]);assert.equal(result.lookbackDays,90);
  const calls=f.calls.filter(call=>call.path==='order/list/get');assert.ok(calls.length>=13&&calls.length<=18);
  assert.equal(calls.at(-1).payload.create_time_range.start_time,1_800_000_000-90*86400);
  assert.equal(f.calls.some(call=>call.path==='order/get'),false);
});

test('discovery fails closed if the buyer or reception version changes during an order summary read',async t=>{
  for(const field of ['buyer','version','mode']){
    const f=fixture(t);f.data.listResponse=()=>({errcode:0,order_id_list:[oid],has_more:false,next_key:''});
    f.hook(path=>{if(path!=='order/get')return;if(field==='buyer')f.db.prepare("UPDATE wechat_buyers SET open_id='other' WHERE conversation_id='chat'").run();else if(field==='mode')f.db.prepare("UPDATE conversations SET mode='human' WHERE id='chat'").run();else f.db.prepare("UPDATE conversations SET version=version+1 WHERE id='chat'").run();});
    await assert.rejects(f.api.discoverForBuyer('chat'),error=>error.status===409);
  }
});

test('discovery rejects caller-selected identities and mutation parameters before any platform call',async t=>{
  const f=fixture(t);
  for(const input of [{openid:'other'},{accountId:'other-shop'},{operation:'refund'},{lookbackDays:91},null])await assert.rejects(f.api.discoverForBuyer('chat',input),error=>error.status===400);
  assert.equal(f.calls.length,0);
});

test('a terminal list page may omit its unused cursor but an ongoing page must supply a valid cursor',async t=>{
  const f=fixture(t);f.data.listResponse=()=>({errcode:0,order_id_list:[],has_more:false});
  assert.equal((await f.api.discoverForBuyer('chat')).searchComplete,true);
  f.data.listResponse=()=>({errcode:0,order_id_list:[],has_more:true});
  assert.equal((await f.api.discoverForBuyer('chat')).searchComplete,false);
});
