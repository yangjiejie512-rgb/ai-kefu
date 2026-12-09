import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {createAccessControl} from '../server/access.mjs';
import {createAftersaleDetails} from '../server/aftersale-details.mjs';
import {createAftersaleReturnLogistics} from '../server/aftersale-return-logistics.mjs';

function fixture(t){
  const db=openStore(':memory:',false);createAccessControl(db);t.after(()=>db.close());
  for(const [uid,role]of [['owner','owner'],['support','support']])db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run(uid,uid,uid,role,'synthetic-unused-hash',0,now(),now());
  for(const aid of ['shop-one','shop-two'])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(aid,'wechat',aid,'','',now(),now());
  db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run('chat','合成买家',null,'seat-presale','ai',0,now());db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run('chat','shop-one');
  db.exec('CREATE TABLE wechat_callbacks(account_id TEXT,fingerprint TEXT,payload TEXT,status TEXT,received_at TEXT,PRIMARY KEY(account_id,fingerprint))');
  const members=new Set(['owner','support']),buyers=new Map([['chat',{account_id:'shop-one',open_id:'buyer-one'}]]),calls=[];let hook=null,counter=0;
  const data={afterSale:{after_sale_order_id:'40001',order_id:'10001',openid:'buyer-one',type:'RETURN',status:'MERCHANT_WAIT_RECEIPT',return_info:{waybill_id:'RETURN123456789012345',delivery_id:'SF',delivery_name:'顺丰速运'}},order:{order_id:'10001',openid:'buyer-one',status:100,order_detail:{delivery_info:{delivery_product_info:[{waybill_id:'FORWARD987654321',delivery_id:'SF',ewaybill_order_id:'50000'}]}}},response:{errcode:0,order_info:{ewaybill_order_id:'60001',waybill_id:'RETURN123456789012345',delivery_id:'SF',ec_order_list:[{ec_order_id:'10001'}],path_info:[{update_time:1800000000,status:2,desc:'合成退货运输节点'},{update_time:1800000060,status:5,desc:'合成快递签收节点'}],sender:{name:'PRIVATE_SENDER',mobile:'PRIVATE_PHONE'},receiver:{address:'PRIVATE_ADDRESS'}}},error:null};
  const platformCall=async(account,path,payload)=>{
    calls.push({account,path,payload:structuredClone(payload)});await hook?.(path,payload);
    if(path==='aftersale/getaftersaleorder')return {errcode:0,after_sale_order:structuredClone(data.afterSale)};
    if(path==='order/get')return {errcode:0,order:structuredClone(data.order)};
    assert.equal(path,'logistics/ewaybill/biz/order/get','No writes or unrelated platform queries permitted');if(data.error)throw data.error;return structuredClone(data.response);
  };
  const details=createAftersaleDetails({db,platformCall,getBuyer:cid=>buyers.get(cid),isMember:uid=>members.has(uid)});
  const before=db.prepare('SELECT total_changes() AS n').get().n;
  const service=createAftersaleReturnLogistics({db,platformCall,validateCase:details.validateCase,assertCurrent:details.assertCurrent,clock:()=>1800000120000});
  assert.equal(db.prepare('SELECT total_changes() AS n').get().n,before);
  const actor={id:'support'},read=(input={aftersaleId:'40001',orderId:'10001'})=>service.read('chat',input,actor);
  function callback(info={},{account='shop-one',status='processed',event='ewaybill_push_path'}={}){
    db.prepare('INSERT INTO wechat_callbacks VALUES (?,?,?,?,?)').run(account,'synthetic-'+(++counter),JSON.stringify({Event:event,waybill_info:{waybill_id:data.afterSale.return_info?.waybill_id,ewaybill_order_id:'60001',update_time:1800000000,status:2,desc:'合成退货运输节点',...info}}),status,now());
  }
  return {db,service,details,data,calls,members,buyers,actor,read,callback,onCall:value=>{hook=value;}};
}

test('an exact return-waybill proof yields scoped official scan events without writes or platform PII',async t=>{
  const f=fixture(t);f.callback();const before=f.db.prepare('SELECT total_changes() AS n').get().n,result=await f.read();
  assert.equal(result.aftersaleId,'40001');assert.equal(result.orderId,'10001');assert.equal(result.state,'available');assert.deepEqual(result.warnings,[]);
  const item=result.items[0];assert.equal(item.waybillId,'RETURN123456789012345');assert.equal(item.carrierId,'SF');assert.equal(item.company,'顺丰速运');assert.equal(item.state,'available');assert.equal(item.statusText,'已签收');assert.equal(item.events.length,2);
  assert.deepEqual(item.latest,{time:new Date(1800000060*1000).toISOString(),description:'合成快递签收节点'});assert.equal(item.checkedAt,new Date(1800000120000).toISOString());assert.equal(JSON.stringify(result).includes('PRIVATE_'),false);
  assert.equal(f.db.prepare('SELECT total_changes() AS n').get().n,before);assert.deepEqual(f.calls.map(row=>row.path),['aftersale/getaftersaleorder','order/get','logistics/ewaybill/biz/order/get']);assert.deepEqual(f.calls[2].payload,{ewaybill_order_id:'60001'});
});

test('the full return waybill remains visible without callbacks and forward shipment IDs never authorize a query',async t=>{
  const f=fixture(t);f.callback({waybill_id:'FORWARD987654321',ewaybill_order_id:'50000',status:5,desc:'PRIVATE_FORWARD_TRACE'});
  for(const options of [{account:'shop-two'},{status:'received'},{event:'unrelated'}])f.callback({status:5,desc:'PRIVATE_WRONG_TRACE'},options);
  f.callback({waybill_id:'RETURN123456789012345-extra',status:5,desc:'PRIVATE_PREFIX_TRACE'});
  const result=await f.read(),item=result.items[0];assert.equal(item.waybillId,f.data.afterSale.return_info.waybill_id);assert.equal(item.state,'unavailable');assert.equal(item.latest,null);assert.deepEqual(item.events,[]);assert.equal(f.calls.length,2);assert.equal(JSON.stringify(result).includes('PRIVATE_'),false);
});

test('a return_info collision with the exact outgoing waybill never reuses its delivered scans',async t=>{
  const f=fixture(t),outgoing=f.data.order.order_detail.delivery_info.delivery_product_info[0];
  f.data.afterSale.return_info.waybill_id=outgoing.waybill_id;
  Object.assign(f.data.response.order_info,{ewaybill_order_id:'50000',waybill_id:outgoing.waybill_id});
  f.callback({ewaybill_order_id:'50000',waybill_id:outgoing.waybill_id,status:5,desc:'PRIVATE_OUTGOING_DELIVERED_SCAN'});
  const result=await f.read(),item=result.items[0];
  assert.equal(item.waybillId,outgoing.waybill_id);assert.equal(item.company,'顺丰速运');assert.equal(item.carrierId,'SF');
  assert.equal(item.state,'unavailable');assert.equal(item.latest,null);assert.deepEqual(item.events,[]);assert.match(item.warning,/原发货单号相同/);
  assert.equal(f.calls.some(call=>call.path==='logistics/ewaybill/biz/order/get'),false);assert.equal(JSON.stringify(result).includes('PRIVATE_OUTGOING'),false);
});

test('missing or different outgoing package information does not itself create a return-waybill collision',async t=>{
  for(const mode of ['absent','empty','different','similar-prefix']){
    const f=fixture(t);f.callback();
    if(mode==='absent')delete f.data.order.order_detail.delivery_info;
    if(mode==='empty')f.data.order.order_detail.delivery_info.delivery_product_info=[];
    if(mode==='similar-prefix')f.data.order.order_detail.delivery_info.delivery_product_info=[{waybill_id:f.data.afterSale.return_info.waybill_id+'-different',delivery_id:'SF'}];
    const result=await f.read();assert.equal(result.items[0].state,'available',mode);assert.equal(result.items[0].events.length,2);assert.equal(f.calls.at(-1).path,'logistics/ewaybill/biz/order/get');
  }
});

test('missing or ambiguous electronic-waybill and carrier IDs cannot initiate external trace requests',async t=>{
  for(const mode of ['missing','ambiguous','unsafe','carrier']){
    const f=fixture(t);
    if(mode==='missing')f.callback({ewaybill_order_id:undefined});
    if(mode==='ambiguous'){f.callback();f.callback({ewaybill_order_id:'60002'});}
    if(mode==='unsafe')f.callback({ewaybill_order_id:Number.MAX_SAFE_INTEGER+1});
    if(mode==='carrier'){f.callback();delete f.data.afterSale.return_info.delivery_id;}
    const result=await f.read();assert.equal(result.items[0].waybillId,'RETURN123456789012345');assert.equal(result.items[0].state,'unavailable');assert.equal(f.calls.length,2,mode);assert.ok(result.warnings.length);
  }
});

test('every electronic-waybill response identity must match before any API or callback traces appear',async t=>{
  for(const patch of [{ewaybill_order_id:'60002'},{waybill_id:'FORWARD987654321'},{delivery_id:'YTO'},{ec_order_list:[{ec_order_id:'99999'}]},{ec_order_list:[]},{delivery_id:undefined}]){
    const f=fixture(t);f.callback({status:5,desc:'PRIVATE_UNVERIFIED_CALLBACK'});Object.assign(f.data.response.order_info,patch);f.data.response.order_info.path_info=[{update_time:1800000060,status:5,desc:'PRIVATE_FOREIGN_TRACE'}];
    const result=await f.read();assert.equal(result.items[0].state,'unavailable');assert.equal(result.items[0].latest,null);assert.deepEqual(result.items[0].events,[]);assert.equal(JSON.stringify(result).includes('PRIVATE_'),false);assert.match(result.items[0].warning,/不一致/);
  }
});

test('readVerified reuses a verified case without fetching order or aftersale documents again',async t=>{
  const f=fixture(t);f.callback();const verified=await f.details.validateCase('chat',{aftersaleId:'40001',orderId:'10001'},f.actor);f.calls.length=0;
  const result=await f.service.readVerified('chat',verified,f.actor);assert.equal(result.items[0].state,'available');assert.deepEqual(f.calls.map(row=>row.path),['logistics/ewaybill/biz/order/get']);
  await assert.rejects(f.service.readVerified('chat',{...verified,orderId:'99999'},f.actor),error=>error.status===403);
});

test('missing and explicitly empty return information remain distinct without inventing progress',async t=>{
  const f=fixture(t);delete f.data.afterSale.return_info;let result=await f.read();assert.equal(result.state,'not-returned');assert.deepEqual(result.items,[]);
  f.data.afterSale.return_info={};result=await f.read();assert.equal(result.state,'empty');assert.deepEqual(result.items,[]);
  f.data.afterSale.return_info={waybill_id:Number.MAX_SAFE_INTEGER+1};result=await f.read();assert.equal(result.state,'partial');assert.deepEqual(result.items,[]);assert.ok(result.warnings.length);
  assert.equal(f.calls.some(row=>row.path==='logistics/ewaybill/biz/order/get'),false);
});

test('merchant receipt and completed/rejected/refunded business states never fabricate courier signature',async t=>{
  const f=fixture(t);for(const status of ['MERCHANT_WAIT_RECEIPT','MERCHANT_REJECT_RETURN','MERCHANT_RETURN_SUCCESS','MERCHANT_REFUND_SUCCESS']){
    f.data.afterSale.status=status;f.data.afterSale.details={receive_product:true};f.data.order.status=100;
    const result=await f.read();assert.equal(result.items[0].latest,null);assert.equal(result.items[0].state,'unavailable');assert.equal(result.items[0].statusText.includes('已签收'),false);
  }
});

test('invalid or absent scan timestamps do not become current progress or substitute callback receipt time',async t=>{
  const f=fixture(t);f.callback({update_time:undefined,status:5,desc:'无时间的节点'});f.data.response.order_info.path_info=[{update_time:'1800000060',status:5,desc:'字符串时间'},{update_time:1800000060000,status:5,desc:'毫秒误作秒'},{update_time:0,status:5,desc:'零时间'},{status:5,desc:'缺时间'}];
  const result=await f.read();assert.equal(result.items[0].state,'unavailable');assert.equal(result.items[0].latest,null);assert.deepEqual(result.items[0].events,[]);assert.ok(result.warnings.length);
});

test('known courier statuses map only verified scan nodes and unknown states retain their actual description',async t=>{
  const f=fixture(t);f.callback({update_time:undefined});f.data.response.order_info.path_info=[{update_time:1800000060,status:987,desc:'承运方返回的节点说明'},{update_time:1800000000,status:1}];
  const result=await f.read();assert.equal(result.items[0].statusText,'物流状态待核实');assert.equal(result.items[0].latest.description,'承运方返回的节点说明');assert.equal('status' in result.items[0].events[0],false);assert.equal(result.items[0].events[1].description,'已揽收');
});

test('access revocation and buyer/shop changes after either platform await cannot return logistics',async t=>{
  const mutations=[f=>f.members.clear(),f=>f.buyers.set('chat',{account_id:'shop-one',open_id:'another-buyer'}),f=>{f.db.prepare('UPDATE conversation_accounts SET account_id=? WHERE conversation_id=?').run('shop-two','chat');f.buyers.set('chat',{account_id:'shop-two',open_id:'buyer-one'});},f=>f.db.prepare('UPDATE access_users SET disabled=1 WHERE id=?').run('support')];
  for(const path of ['aftersale/getaftersaleorder','order/get','logistics/ewaybill/biz/order/get'])for(const mutate of mutations){
    const f=fixture(t);f.callback();f.onCall(current=>{if(current===path)mutate(f);});await assert.rejects(f.read(),error=>[401,409].includes(error.status));
  }
});

test('foreign buyer documents and caller order mismatch fail before a trace request',async t=>{
  for(const kind of ['after','order','input']){
    const f=fixture(t);f.callback();if(kind==='after')f.data.afterSale.openid='foreign';if(kind==='order')f.data.order.openid='foreign';
    await assert.rejects(f.read({aftersaleId:'40001',orderId:kind==='input'?'99999':'10001'}),error=>error.status===403);assert.equal(f.calls.some(row=>row.path==='logistics/ewaybill/biz/order/get'),false);
  }
});

test('transport failures retain the full waybill but authentication failures are never masked',async t=>{
  const f=fixture(t);f.callback();f.data.error=Error('PRIVATE_NETWORK_DETAILS');let result=await f.read();assert.equal(result.items[0].waybillId,'RETURN123456789012345');assert.equal(result.items[0].state,'unavailable');assert.equal(JSON.stringify(result).includes('PRIVATE_'),false);
  for(const status of [401,403]){f.data.error=Object.assign(Error('权限已撤销'),{status});await assert.rejects(f.read(),error=>error.status===status);}
});

test('callback floods fail closed instead of treating a truncated ID list as unique',async t=>{
  const f=fixture(t);f.db.exec('BEGIN');for(let index=0;index<1001;index++)f.callback();f.db.exec('COMMIT');
  const result=await f.read();assert.equal(result.items[0].state,'unavailable');assert.match(result.items[0].warning,/过多/);assert.equal(f.calls.length,2);
});

test('large path lists are bounded and cannot claim their selected portion is the latest progress',async t=>{
  const f=fixture(t);f.callback();f.data.response.order_info.path_info=Array.from({length:150},(_,index)=>({update_time:1800000000+index,status:2,desc:'合成轨迹'+index}));
  const result=await f.read();assert.equal(result.state,'partial');assert.ok(result.items[0].events.length<=100);assert.equal(result.items[0].latest,null);assert.match(result.items[0].statusText,/最新.*待核实/);assert.ok(result.warnings.some(value=>value.includes('部分轨迹')));
});
