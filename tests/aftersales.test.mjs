import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {createAccessControl} from '../server/access.mjs';
import {createAftersales} from '../server/aftersales.mjs';

const copy=value=>structuredClone(value);
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
function fixture(t,{legacySchema=false}={}){
  const db=openStore(':memory:');createAccessControl(db);let time=1_800_000_000_000;
  for(const [user,role] of [['owner','owner'],['support','support']])db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run(user,user,user,role,'mock-hash-never-used-for-authentication',0,now(),now());
  for(const cid of ['chat-one','chat-two'])db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run(cid,'测试买家',null,'seat-presale','human',0,now());
  db.prepare("INSERT INTO channel_accounts VALUES ('shop-one','wechat','测试店铺','','',?,?)").run(now(),now());
  db.prepare("INSERT INTO conversation_accounts VALUES ('chat-one','shop-one')").run();
  if(legacySchema)db.exec("CREATE TABLE aftersales_plans(id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL REFERENCES conversations(id),account_id TEXT NOT NULL,prepared_by TEXT NOT NULL,operation TEXT NOT NULL,payload TEXT NOT NULL,source_hash TEXT NOT NULL,summary TEXT NOT NULL,amount_cents INTEGER,state TEXT NOT NULL,expires_at INTEGER NOT NULL,created_at TEXT NOT NULL,result TEXT NOT NULL DEFAULT '{}')");
  const data={order:{order_id:'10001',openid:'buyer-one',status:30,order_detail:{price_info:{order_price:12000},product_infos:[{product_id:'20001',sku_id:'30001',title:'测试衣服',sku_cnt:2,real_price:10000,on_aftersale_sku_cnt:0,finish_aftersale_sku_cnt:0}]},aftersale_detail:{aftersale_order_list:[]},delivery_info:{receiver_name:'PRIVATE-NAME',phone:'PRIVATE-PHONE',address:'PRIVATE-ADDRESS'}},afterSale:{after_sale_order_id:'40001',order_id:'10001',openid:'buyer-one',type:'REFUND',status:'MERCHANT_PROCESSING',refund_info:{amount:5000},product_info:{product_id:'20001',sku_id:'30001',count:1},return_info:{address:'PRIVATE-RETURN-ADDRESS'}},skus:['30002','30003'],addresses:['60001'],address:{address_id:'60001',name:'退货仓库',recv_addr:true,address_info:{detail_info:'PRIVATE-RETURN-ADDRESS',tel_number:'PRIVATE-PHONE'}},reasons:[{reason:'10000014',reason_text:'双方协商一致退款'},{reason:'10000021',reason_text:'质量问题'},{reason:'10001358',reason_text:'双方协商一致换货'}],buyer:{account_id:'shop-one',open_id:'buyer-one'}};
  const calls=[],writes=[];let onRead=null,onSubmit=null,assignmentCheck=()=>{};
  const readPaths=new Set(['order/get','aftersale/getaftersaleorder','aftersale/getexchangeableskulist','merchant/address/list','merchant/address/get','aftersale/reason/get']);
  async function platformCall(account,path,payload){
    calls.push({account,path,payload:copy(payload)});
    if(readPaths.has(path)){
      if(onRead)await onRead(path,payload);
      if(path==='order/get')return {order:copy(data.order)};
      if(path==='aftersale/getaftersaleorder')return {after_sale_order:copy(data.afterSale)};
      if(path==='aftersale/getexchangeableskulist')return {sku_id_list:copy(data.skus)};
      if(path==='merchant/address/get')return {address_detail:copy(data.address)};
      if(path==='aftersale/reason/get')return {reason_list:copy(data.reasons)};
      return {address_id_list:copy(data.addresses)};
    }
    writes.push({account,path,payload:copy(payload)});if(onSubmit)await onSubmit(path,payload);return {after_sale_order_id:'50001'};
  }
  const api=createAftersales({db,platformCall,getBuyer:()=>copy(data.buyer),clock:()=>time,assertAssignee:(cid,actor)=>assignmentCheck(cid,actor)});t.after(()=>db.close());
  const owner={id:'owner',role:'owner'},support={id:'support',role:'support'};
  const refund=(extra={})=>({operation:'refund-difference',orderId:'10001',productId:'20001',skuId:'30001',amount:'10.00',...extra});
  const prepare=(input=refund(),actor=support,cid='chat-one')=>api.prepare(cid,input,actor);
  const execute=(plan,actor=owner,extra={},cid='chat-one')=>api.execute(cid,{planId:plan.id,confirm:true,previewHash:plan.previewHash,...extra},actor);
  return {db,api,data,calls,writes,owner,support,refund,prepare,execute,advance:ms=>{time+=ms;},onRead:fn=>{onRead=fn;},onSubmit:fn=>{onSubmit=fn;},onAssignmentCheck:fn=>{assignmentCheck=fn;}};
}

test('lookup verifies buyer ownership and exact platform identifiers without exposing order PII',async t=>{
  const f=fixture(t);const view=await f.api.lookup('chat-one',{orderId:'10001'});assert.equal(view.order.products[0].paidCents,10000);assert.equal(JSON.stringify(view).includes('PRIVATE-'),false);assert.equal(JSON.stringify(view).includes('buyer-one'),false);
  f.data.order.openid='someone-else';await assert.rejects(f.api.lookup('chat-one',{orderId:'10001'}),e=>e.status===403);f.data.order.openid='buyer-one';
  f.data.order.order_id='99999';await assert.rejects(f.api.lookup('chat-one',{orderId:'10001'}),e=>e.status===502);f.data.order.order_id='10001';
  await assert.rejects(f.api.lookup('chat-one',{orderId:9007199254740992}),/精度/);await assert.rejects(f.api.lookup('chat-one',{orderId:'10001 OR 1=1'}),/完整数字/);
  f.data.afterSale.openid='someone-else';await assert.rejects(f.api.lookup('chat-one',{aftersaleId:'40001'}),e=>e.status===403);
  f.data.afterSale.openid='buyer-one';f.data.afterSale.after_sale_order_id='40002';await assert.rejects(f.api.lookup('chat-one',{aftersaleId:'40001'}),e=>e.status===502);
});

test('lookup rechecks buyer and account mapping after asynchronous platform reads',async t=>{
  const f=fixture(t);f.onRead(async()=>{f.data.buyer.account_id='another-shop';});await assert.rejects(f.api.lookup('chat-one',{orderId:'10001'}),e=>e.status===409);assert.equal(f.writes.length,0);
});

test('staff lookup shows WeChat merchant notes from the verified parent order without changing either system',async t=>{
  const f=fixture(t),note='已核对尺码\n按原订单发货';
  f.data.order.order_detail.ext_info={merchant_notes:note,customer_notes:'PRIVATE-BUYER-NOTE'};
  const read=input=>f.api.lookup('chat-one',input,f.support);
  const byOrder=await read({orderId:'10001'});
  assert.deepEqual(byOrder.order.merchantNote,{available:true,text:note});
  assert.deepEqual(f.calls.map(call=>call.path),['order/get']);
  assert.doesNotMatch(JSON.stringify(byOrder),/PRIVATE-|buyer-one/);
  assert.deepEqual((await read({aftersaleId:'40001'})).order.merchantNote,{available:true,text:note});
  assert.equal(Object.hasOwn((await f.api.lookup('chat-one',{orderId:'10001'})).order,'merchantNote'),false);

  f.data.order.order_detail.ext_info.merchant_notes='';
  assert.deepEqual((await read({orderId:'10001'})).order.merchantNote,{available:true,text:''});
  delete f.data.order.order_detail.ext_info.merchant_notes;
  assert.equal((await read({orderId:'10001'})).order.merchantNote.available,false);
  f.data.order.order_detail.ext_info.merchant_notes=42;
  assert.equal((await read({orderId:'10001'})).order.merchantNote.available,false);
  assert.equal(f.writes.length,0);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM aftersales_plans').get().n,0);
});

test('staff lookup withholds the order note from the wrong buyer and a revoked account',async t=>{
  const f=fixture(t),read=()=>f.api.lookup('chat-one',{orderId:'10001'},f.support);
  f.data.order.order_detail.ext_info={merchant_notes:'内部备注'};
  f.data.order.openid='other-buyer';
  await assert.rejects(read(),{status:403});
  f.data.order.openid='buyer-one';
  f.onRead(()=>f.db.prepare("UPDATE access_users SET disabled=1 WHERE id='support'").run());
  await assert.rejects(read(),{status:401});
  const count=f.calls.length;
  await assert.rejects(read(),{status:401});
  assert.equal(f.calls.length,count);
  assert.equal(f.writes.length,0);
});

test('staff lookup rejects missing or changed shop bindings for an original order note',async t=>{
  const f=fixture(t),read=()=>f.api.lookup('chat-one',{orderId:'10001'},f.support);
  f.data.order.order_detail.ext_info={merchant_notes:'内部备注'};
  f.db.prepare("INSERT INTO channel_accounts VALUES ('shop-two','wechat','其他测试店铺','','',?,?)").run(now(),now());
  f.onRead(()=>f.db.prepare("UPDATE conversation_accounts SET account_id='shop-two' WHERE conversation_id='chat-one'").run());
  await assert.rejects(read(),{status:409});
  const count=f.calls.length;
  f.db.prepare("DELETE FROM conversation_accounts WHERE conversation_id='chat-one'").run();
  await assert.rejects(read(),{status:409});
  assert.equal(f.calls.length,count);
  assert.equal(f.writes.length,0);
});

test('preparing a reviewed draft migrates the legacy schema and inserts all columns exactly once',async t=>{
  const f=fixture(t,{legacySchema:true});const plan=await f.prepare();assert.equal(plan.state,'prepared');assert.equal(plan.amountCents,1000);assert.equal(plan.canExecute,false);assert.match(plan.previewHash,/^[a-f0-9]{64}$/);assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM pragma_table_info('aftersales_plans')").get().n,15);
  const stored=f.db.prepare('SELECT * FROM aftersales_plans').get();assert.equal(stored.order_ref,'10001');assert.equal(stored.prepared_by,'support');assert.equal(f.writes.length,0);assert.equal(JSON.stringify(plan).includes('PRIVATE-'),false);assert.equal(JSON.stringify(plan).includes('source_hash'),false);
  const again=await f.prepare();assert.equal(again.id,plan.id);assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM aftersales_plans').get().n,1);
});

test('amount input uses exact integer cents and never exceeds the product or order paid amount',async t=>{
  const f=fixture(t);for(const amount of [undefined,null,0,1.23,'0','-1','1.001','1e2','NaN',' 1.00','1.','1000000000'])await assert.rejects(f.prepare(f.refund({amount})),/金额/);
  const plan=await f.prepare(f.refund({amount:'0.29'}));assert.equal(plan.amountCents,29);assert.equal(JSON.parse(f.db.prepare('SELECT payload FROM aftersales_plans WHERE id=?').get(plan.id).payload).amount,29);
  await assert.rejects(f.prepare(f.refund({amount:'100.01'})),/实付金额/);f.data.order.order_detail.price_info.order_price=500;await assert.rejects(f.prepare(f.refund({amount:'5.01'})),/实付金额/);
  f.data.order.order_detail.price_info.order_price=12000;const product=f.data.order.order_detail.product_infos[0];delete product.real_price;product.sale_price=9900;await assert.rejects(f.prepare(),/实付金额/);
  product.estimate_price=800;product.change_price=2000;product.is_change_price=true;await assert.rejects(f.prepare(),/实付金额/);assert.equal((await f.api.lookup('chat-one',{orderId:'10001'})).order.products[0].paidCents,800);
});

test('SKU ownership, integer quantity and already-returned units are checked before making a draft',async t=>{
  const f=fixture(t);for(const count of [0,-1,1.5,true,'1e0','01',null,3])await assert.rejects(f.prepare(f.refund({operation:'request-refund',count})),/数量/);
  await assert.rejects(f.prepare(f.refund({skuId:'39999'})),/不在当前订单/);f.data.order.order_detail.product_infos[0].on_aftersale_sku_cnt=1;f.data.order.order_detail.product_infos[0].finish_aftersale_sku_cnt=1;await assert.rejects(f.prepare(),/数量/);
  f.data.order.status=10;await assert.rejects(f.prepare(),e=>e.status===409);assert.equal(f.writes.length,0);
});

test('exchange drafts use the official sku_id_list response and send exactly one unit without a refund amount',async t=>{
  const f=fixture(t);const input=f.refund({operation:'request-exchange',newSkuId:'30002',count:1});await assert.rejects(f.prepare({...input,count:2}),/只支持1件/);await assert.rejects(f.prepare({...input,newSkuId:'39999'}),/允许的可换货列表/);
  const plan=await f.prepare(input);assert.equal(plan.amountCents,null);await f.execute(plan);assert.equal(f.writes.length,1);assert.equal(f.writes[0].path,'aftersale/genaftersaleorder');assert.equal(f.writes[0].payload.type,'EXCHANGE');assert.equal(f.writes[0].payload.count,1);assert.equal('amount' in f.writes[0].payload,false);assert.deepEqual(f.writes[0].payload.exchange_sku_info,{new_sku_id:'30002'});
  assert.ok(f.calls.some(c=>c.path==='aftersale/getexchangeableskulist'&&c.payload.order_id==='10001'&&c.payload.product_id==='20001'&&c.payload.sku_id==='30001'));
});

test('merchant return requests use RETURN, exact cents and quantity, verified address and explicitly chosen platform reason',async t=>{
  const f=fixture(t),input=f.refund({operation:'request-return',count:'2',amount:'50.29',addressId:'60001',reasonCode:'10000021',description:'已核实需要退货退款'});
  const plan=await f.prepare(input);assert.equal(plan.operation,'request-return');assert.equal(plan.amountCents,5029);assert.equal(plan.canExecute,false);assert.match(plan.summary,/退货退款/);assert.match(plan.summary,/60001/);assert.equal(f.writes.length,0);
  const stored=JSON.parse(f.db.prepare('SELECT payload FROM aftersales_plans WHERE id=?').get(plan.id).payload);assert.equal(typeof stored._returnAddressHash,'string');assert.equal(JSON.stringify(plan).includes('PRIVATE-'),false);
  const result=await f.execute(plan);assert.equal(result.state,'submitted');assert.equal(f.writes.length,1);
  const sent=f.writes[0];assert.equal(sent.path,'aftersale/genaftersaleorder');assert.deepEqual({...sent.payload,request_id:'stable-id'},{request_id:'stable-id',order_id:'10001',product_id:'20001',sku_id:'30001',amount:5029,reason:'10000021',type:'RETURN',count:2,address_id:'60001',desc:'已核实需要退货退款'});
  assert.equal('_returnAddressHash' in sent.payload,false);assert.equal(JSON.stringify(sent).includes('PRIVATE-'),false);assert.equal(f.calls.filter(c=>c.path==='merchant/address/get').length,2);assert.equal(f.calls.filter(c=>c.path==='aftersale/reason/get').length,2);
  assert.equal((await f.execute(plan)).state,'submitted');assert.equal(f.writes.length,1);
});

test('merchant return requests can submit a verified default return address and recheck it before any write',async t=>{
  const f=fixture(t);
  const input=f.refund({operation:'request-return',addressId:'60001',reasonCode:'10000014'});
  f.data.address.recv_addr=0;
  f.data.address.default_recv=1;
  const plan=await f.prepare(input);
  assert.equal(plan.state,'prepared');
  assert.equal(f.writes.length,0);

  f.data.address.default_recv=0;
  await assert.rejects(f.execute(plan),/退货收件地址/);
  f.data.address.default_recv=1;
  f.data.addresses=[];
  await assert.rejects(f.execute(plan),/有效的退货地址/);
  assert.equal(f.writes.length,0);

  f.data.addresses=['60001'];
  const result=await f.execute(plan);
  assert.equal(result.state,'submitted');
  assert.equal(f.writes.length,1);
  assert.equal(f.writes[0].account,'shop-one');
  assert.equal(f.writes[0].path,'aftersale/genaftersaleorder');
  assert.equal(f.writes[0].payload.address_id,'60001');
});

test('merchant return requests require live allowed reasons and a real receiving address from the same shop',async t=>{
  const f=fixture(t),input=f.refund({operation:'request-return',addressId:'60001',reasonCode:'10000014'});
  await assert.rejects(f.prepare({...input,addressId:'69999'}),/有效的退货地址/);
  await assert.rejects(f.prepare({...input,addressId:undefined}),/编号/);
  for(const recv of [false,0,'true','1',null]){f.data.address.recv_addr=recv;await assert.rejects(f.prepare(input),/退货收件地址/);}
  f.data.address.recv_addr=true;f.data.address.address_id='69999';await assert.rejects(f.prepare(input),/退货收件地址/);f.data.address.address_id='60001';
  for(const reasonCode of [undefined,10000014,'10001358','99999999'])await assert.rejects(f.prepare({...input,reasonCode}),/退货原因/);
  f.data.address.address_id=60001;f.data.address.recv_addr=1;const plan=await f.prepare(input);assert.equal(plan.state,'prepared');assert.equal(f.writes.length,0);
});

test('platform numeric return reason identifiers match the form strings and are rechecked before submission',async t=>{
  const f=fixture(t),input=f.refund({operation:'request-return',count:'1',addressId:'60001',reasonCode:'10000021'});
  f.data.reasons=f.data.reasons.map(row=>({...row,reason:Number(row.reason)}));
  const plan=await f.prepare(input);assert.equal(plan.state,'prepared');assert.equal(f.writes.length,0);
  const result=await f.execute(plan);assert.equal(result.state,'submitted');assert.equal(f.writes.length,1);assert.equal(f.writes[0].payload.reason,'10000021');
});

test('normalizing reason IDs cannot authorize a removed, unsafe or exchange-only platform reason',async t=>{
  const f=fixture(t),input=f.refund({operation:'request-return',count:'1',addressId:'60001',reasonCode:'10000021'});
  f.data.reasons=[{reason:10000021,reason_text:'质量问题'}];const plan=await f.prepare(input);
  f.data.reasons=[{reason:10000014,reason_text:'协商退款'}];await assert.rejects(f.execute(plan),/退货原因/);assert.equal(f.writes.length,0);
  f.data.reasons=[{reason:Number.MAX_SAFE_INTEGER+1,reason_text:'无法核实的编号'}];
  await assert.rejects(f.prepare({...input,reasonCode:String(Number.MAX_SAFE_INTEGER+1)}),/退货原因/);
  f.data.reasons=[{reason:10001358,reason_text:'协商换货'}];await assert.rejects(f.prepare({...input,reasonCode:'10001358'}),/退货原因/);assert.equal(f.writes.length,0);
});

test('merchant returns enforce remaining quantity, actual payment, order ownership and status before a preview',async t=>{
  const f=fixture(t),input=f.refund({operation:'request-return',addressId:'60001',reasonCode:'10000014'});
  for(const count of [0,-1,1.5,'01',3])await assert.rejects(f.prepare({...input,count}),/数量/);
  await assert.rejects(f.prepare({...input,amount:'100.01'}),/实付金额/);await assert.rejects(f.prepare({...input,skuId:'39999'}),/不在当前订单/);
  f.data.order.openid='another-buyer';await assert.rejects(f.prepare(input),e=>e.status===403);f.data.order.openid='buyer-one';
  f.data.order.order_detail.product_infos[0].on_aftersale_sku_cnt=2;await assert.rejects(f.prepare(input),/数量/);f.data.order.order_detail.product_infos[0].on_aftersale_sku_cnt=0;
  f.data.order.status=10;await assert.rejects(f.prepare(input),e=>e.status===409);assert.equal(f.writes.length,0);assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM aftersales_plans').get().n,0);
});

test('merchant return approval remains owner-only and changed return addresses invalidate confirmation before any write',async t=>{
  const f=fixture(t),input=f.refund({operation:'request-return',addressId:'60001',reasonCode:'10000014'}),plan=await f.prepare(input);
  await assert.rejects(f.execute(plan,{id:'support',role:'owner'}),e=>e.status===403);
  f.data.address.address_info.detail_info='CHANGED-PRIVATE-ADDRESS';await assert.rejects(f.execute(plan),/退货地址已变化/);assert.equal(f.writes.length,0);
  f.data.address.address_info.detail_info='PRIVATE-RETURN-ADDRESS';f.data.address.recv_addr=0;await assert.rejects(f.execute(plan),/退货收件地址/);assert.equal(f.writes.length,0);
  f.data.address.recv_addr=true;f.data.order.status=100;await assert.rejects(f.execute(plan),/状态已变化/);assert.equal(f.writes.length,0);
});

test('return preparation rejects invalid reasons and non-return addresses and accepts documented numeric address flags',async t=>{
  const f=fixture(t),input=f.refund({operation:'request-return',addressId:'60001',reasonCode:'10000021'});
  for(const reasonCode of [undefined,10000021,'10001358','99999999'])await assert.rejects(f.prepare({...input,reasonCode}),/退货原因/);
  await assert.rejects(f.prepare({...input,addressId:'69999'}),/有效的退货地址/);
  f.data.address.recv_addr=false;await assert.rejects(f.prepare(input),/退货收件地址/);
  f.data.address.recv_addr=1;f.data.address.address_id=60001;const plan=await f.prepare(input);assert.equal(plan.state,'prepared');
  f.data.reasons=[];await assert.rejects(f.execute(plan),/允许的原因列表/);assert.equal(f.writes.length,0);
});

test('a submitted merchant return keeps the original order duplicate guard across different operations',async t=>{
  const f=fixture(t),input=f.refund({operation:'request-return',addressId:'60001',reasonCode:'10000021'}),plan=await f.prepare(input);
  await f.execute(plan);f.advance(60_001);
  await assert.rejects(f.prepare(f.refund({operation:'request-refund'})),/状态尚未更新/);
  f.data.address.name='另一退货仓';await assert.rejects(f.prepare(input),/状态尚未更新/);assert.equal(f.writes.length,1);
});

test('existing refunds use the official refund_info.amount and only valid state transitions',async t=>{
  const f=fixture(t);const input={operation:'accept-refund',aftersaleId:'40001'};f.data.afterSale.refund_info.refund_amount=1;
  const plan=await f.prepare(input);assert.equal(plan.amountCents,5000);await f.execute(plan);assert.deepEqual(f.writes[0],{account:'shop-one',path:'aftersale/acceptapply',payload:{after_sale_order_id:'40001',accept_type:2}});
  for(const [type,status] of [['EXCHANGE','MERCHANT_PROCESSING'],['RETURN','MERCHANT_PROCESSING'],['REFUND','REFUND_SUCCESS']]){f.data.afterSale.type=type;f.data.afterSale.status=status;await assert.rejects(f.prepare(input),/状态/);}
  f.data.afterSale.type='RETURN';f.data.afterSale.status='MERCHANT_WAIT_RECEIPT';f.data.afterSale.refund_info.amount=11000;await assert.rejects(f.prepare(input),/实付金额/);
});

test('return approval checks the shop return address and exchange shipment uses the documented payload',async t=>{
  const f=fixture(t);f.data.afterSale.type='RETURN';const input={operation:'accept-return',aftersaleId:'40001',addressId:'60001'};await assert.rejects(f.prepare({...input,addressId:'69999'}),/有效的退货地址/);
  f.data.address.recv_addr=false;
  f.data.address.default_recv=true;
  const plan=await f.prepare(input);await f.execute(plan);assert.deepEqual(f.writes[0].payload,{after_sale_order_id:'40001',accept_type:1,address_id:'60001'});
  f.advance(60_001);f.data.afterSale.type='EXCHANGE';f.data.afterSale.status='MERCHANT_WAIT_RECEIPT';const shipment=await f.prepare({operation:'exchange-ship',aftersaleId:'40001',waybillId:'SF12345678',deliveryId:'SF'});await f.execute(shipment);assert.equal(f.writes[1].path,'aftersale/acceptexchangereship');assert.deepEqual(f.writes[1].payload,{after_sale_order_id:'40001',waybill_id:'SF12345678',delivery_id:'SF'});
});

test('approving an existing return or exchange requires a current return receiving address and blocks address drift before submission',async t=>{
  for(const type of ['RETURN','EXCHANGE']){
    const f=fixture(t);f.data.afterSale.type=type;const input={operation:'accept-return',aftersaleId:'40001',addressId:'60001'};
    f.data.address.recv_addr=false;await assert.rejects(f.prepare(input),/退货收件地址/);assert.equal(f.writes.length,0);
    f.data.address.recv_addr=true;const plan=await f.prepare(input);
    f.data.address.address_info.detail_info='CHANGED-RETURN-ADDRESS';await assert.rejects(f.execute(plan),/退货地址已变化/);assert.equal(f.writes.length,0);
    f.data.address.address_info.detail_info='PRIVATE-RETURN-ADDRESS';f.data.address.recv_addr=0;await assert.rejects(f.execute(plan),/退货收件地址/);assert.equal(f.writes.length,0);
    f.data.address.recv_addr=true;f.data.addresses=[];await assert.rejects(f.execute(plan),/有效的退货地址/);assert.equal(f.writes.length,0);
    f.data.addresses=['60001'];assert.equal((await f.execute(plan)).state,'submitted');
    assert.deepEqual(f.writes[0].payload,{after_sale_order_id:'40001',accept_type:1,address_id:'60001'});
  }
});

test('only the current active database owner may submit even when support forges the role property',async t=>{
  const f=fixture(t);const plan=await f.prepare();await assert.rejects(f.execute(plan,{id:'support',role:'owner'}),e=>e.status===403&&e.isAccessError);assert.equal(f.writes.length,0);
  f.db.prepare("UPDATE access_users SET disabled=1 WHERE id='owner'").run();await assert.rejects(f.execute(plan),e=>e.status===401);f.db.prepare("UPDATE access_users SET disabled=0 WHERE id='owner'").run();
  f.onRead(async()=>{f.db.prepare("UPDATE access_users SET role='support' WHERE id='owner'").run();});await assert.rejects(f.execute(plan),e=>e.status===403);assert.equal(f.writes.length,0);assert.equal(f.db.prepare('SELECT state FROM aftersales_plans WHERE id=?').get(plan.id).state,'prepared');
});

test('draft creation rechecks the actor, manual mode and buyer mapping after reads',async t=>{
  const f=fixture(t);f.onRead(async()=>{f.db.prepare("UPDATE access_users SET disabled=1 WHERE id='support'").run();});await assert.rejects(f.prepare(),e=>e.status===401);f.db.prepare("UPDATE access_users SET disabled=0 WHERE id='support'").run();
  f.onRead(async()=>{f.db.prepare("UPDATE conversations SET mode='ai' WHERE id='chat-one'").run();});await assert.rejects(f.prepare(),e=>e.status===409);f.db.prepare("UPDATE conversations SET mode='human' WHERE id='chat-one'").run();
  f.onRead(async()=>{f.data.buyer.account_id='another-shop';});await assert.rejects(f.prepare(),e=>e.status===409);assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM aftersales_plans').get().n,0);assert.equal(f.writes.length,0);
});

test('final submission rechecks manual mode and buyer mapping after the asynchronous freshness query',async t=>{
  const f=fixture(t);const plan=await f.prepare();f.onRead(async()=>{f.db.prepare("UPDATE conversations SET mode='ai' WHERE id='chat-one'").run();});await assert.rejects(f.execute(plan),e=>e.status===409);f.db.prepare("UPDATE conversations SET mode='human' WHERE id='chat-one'").run();
  f.onRead(async()=>{f.data.buyer.account_id='another-shop';});await assert.rejects(f.execute(plan),e=>e.status===409);assert.equal(f.writes.length,0);
});

test('confirmation is bound to an untampered five-minute preview and the exact conversation',async t=>{
  const f=fixture(t);const plan=await f.prepare();await assert.rejects(f.execute(plan,f.owner,{confirm:false}),/确认/);await assert.rejects(f.execute(plan,f.owner,{previewHash:undefined}),/预览/);await assert.rejects(f.execute(plan,f.owner,{previewHash:'0'.repeat(64)}),/预览/);await assert.rejects(f.execute(plan,f.owner,{},'chat-two'),e=>e.status===404);
  f.db.prepare('UPDATE aftersales_plans SET payload=? WHERE id=?').run(JSON.stringify({order_id:'99999',amount:500}),plan.id);await assert.rejects(f.execute(plan),/预览/);assert.equal(f.writes.length,0);
});

test('expiry is enforced both before and after refresh, and any full-source change invalidates the preview',async t=>{
  const f=fixture(t);const plan=await f.prepare();f.advance(300_000);await assert.rejects(f.execute(plan),/过期/);
  const fresh=await f.prepare();f.onRead(async()=>{f.advance(300_000);});await assert.rejects(f.execute(fresh),/过期/);f.onRead(null);
  const latest=await f.prepare();f.data.order.delivery_info.address='changed-private-address';await assert.rejects(f.execute(latest),/状态已变化/);assert.equal(f.writes.length,0);
});

test('concurrent submits of one reviewed draft make exactly one platform request and one audit entry',async t=>{
  const f=fixture(t);const plan=await f.prepare(),entered=deferred(),release=deferred();f.onSubmit(async()=>{entered.resolve();await release.promise;});
  const first=f.execute(plan);await entered.promise;const second=await f.execute(plan);assert.equal(second.state,'executing');release.resolve();const completed=await first;assert.equal(completed.state,'submitted');assert.equal((await f.execute(plan)).state,'submitted');assert.equal(f.writes.length,1);assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM aftersales_action_log').get().n,1);
});

test('different drafts for the same order cannot execute simultaneously or duplicate an unreconciled submission',async t=>{
  const f=fixture(t);const one=await f.prepare(),two=await f.prepare(f.refund({amount:'11.00'})),entered=deferred(),release=deferred();f.onSubmit(async()=>{entered.resolve();await release.promise;});const pending=f.execute(one);await entered.promise;
  await assert.rejects(f.execute(two),e=>e.status===409);await assert.rejects(f.prepare(f.refund({amount:'12.00'})),e=>e.status===409);release.resolve();await pending;f.advance(60_001);
  await assert.rejects(f.prepare(f.refund({amount:'12.00'})),/状态尚未更新/);assert.equal(f.writes.length,1);f.data.order.status=100;const refreshed=await f.prepare(f.refund({amount:'12.00'}));assert.equal(refreshed.state,'prepared');
});

test('the per-order cooldown starts at submission time rather than the older draft creation time',async t=>{
  const f=fixture(t);const plan=await f.prepare();f.advance(240_000);await f.execute(plan);f.data.order.status=100;await assert.rejects(f.prepare(f.refund({amount:'12.00'})),/刚提交/);f.advance(60_001);assert.equal((await f.prepare(f.refund({amount:'12.00'}))).state,'prepared');
});

test('uncertain network results are never retried and prevent a new request with another request_id',async t=>{
  const f=fixture(t);const plan=await f.prepare();f.onSubmit(async()=>{throw new Error('PRIVATE-token-and-provider-response');});const result=await f.execute(plan);assert.equal(result.state,'unknown');assert.equal(JSON.stringify(result).includes('PRIVATE-'),false);assert.equal((await f.execute(plan)).state,'unknown');f.data.order.status=100;await assert.rejects(f.prepare(f.refund({amount:'12.00'})),/结果待核对/);assert.equal(f.writes.length,1);
});

test('provider already-requested errors remain uncertain while definite rejections expose only a safe failure',async t=>{
  const f=fixture(t);let plan=await f.prepare();f.onSubmit(async()=>{throw Object.assign(new Error('PRIVATE-provider-info'),{platformRejected:true,wechatCode:10021089});});let result=await f.execute(plan);assert.equal(result.state,'unknown');assert.equal(result.result.code,10021089);
  f.db.prepare("UPDATE aftersales_plans SET state='failed' WHERE id=?").run(plan.id);plan=await f.prepare(f.refund({amount:'11.00'}));f.onSubmit(async()=>{throw Object.assign(new Error('PRIVATE-provider-info'),{platformRejected:true,wechatCode:48001});});result=await f.execute(plan);assert.equal(result.state,'failed');assert.match(result.result.message,/48001/);assert.equal(JSON.stringify(result).includes('PRIVATE-'),false);await f.execute(plan);assert.equal(f.writes.length,2);
});

test('reviewed handling notes are saved for every operation, hash-bound and never silently truncated',async t=>{
  const f=fixture(t);const description='[核实原因]买家确认需要退款\n[处理说明]已确认商品及金额';const input={operation:'accept-refund',aftersaleId:'40001',description};const plan=await f.prepare(input);assert.equal(plan.description,description);assert.ok(plan.summary.includes(description));assert.equal(f.db.prepare('SELECT description FROM aftersales_plans WHERE id=?').get(plan.id).description,description);
  const changed=await f.prepare({...input,description:'另一条核实说明'});assert.notEqual(changed.id,plan.id);assert.notEqual(changed.previewHash,plan.previewHash);await assert.rejects(f.prepare({...input,description:'字'.repeat(501)}),/最多500字/);await assert.rejects(f.prepare({...input,description:{reason:'无效'}}),/最多500字/);
  await f.execute(plan);assert.equal('desc' in f.writes[0].payload,false);
});

test('return handling remarks survive reopening the plan and cannot change after its confirmation hash was reviewed',async t=>{
  for(const operation of ['request-return','accept-return']){
    const f=fixture(t);f.data.afterSale.type='RETURN';
    const description='[核实原因]买家申请退货\n[处理说明]退回后核对商品与配件，已记录沟通情况';
    const input=operation==='request-return'?f.refund({operation,count:'1',addressId:'60001',reasonCode:'10000021',description}):{operation,aftersaleId:'40001',addressId:'60001',description};
    const plan=await f.prepare(input);assert.equal(f.writes.length,0);
    const reopened=f.api.list('chat-one',f.owner).plans.find(row=>row.id===plan.id);
    assert.equal(reopened.description,description);assert.ok(reopened.summary.includes(description));
    f.db.prepare('UPDATE aftersales_plans SET description=? WHERE id=?').run('另一份未核对的备注',plan.id);
    await assert.rejects(f.execute(plan),/预览已变化/);assert.equal(f.writes.length,0);
  }
});

test('draft preparation rechecks the assignee after awaited reads while the owner can review another agent draft',async t=>{
  const f=fixture(t);let assignee='support',checks=0;f.onAssignmentCheck((cid,actor)=>{checks++;assert.equal(cid,'chat-one');if(actor.id!==assignee)throw Object.assign(new Error('会话已重新分配'),{status:409});});
  f.onRead(async()=>{assignee='owner';});await assert.rejects(f.prepare(),e=>e.status===409);assert.equal(checks,2);assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM aftersales_plans').get().n,0);
  assignee='support';f.onRead(null);const plan=await f.prepare();assignee='someone-else';const checkedBefore=checks;assert.equal((await f.execute(plan)).state,'submitted');assert.equal(checks,checkedBefore);
});
