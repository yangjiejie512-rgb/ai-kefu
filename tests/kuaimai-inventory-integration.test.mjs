import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,sep} from 'node:path';
import {createApp} from '../server/app.mjs';
import {now} from '../server/store.mjs';

const pid='100019597044',otherPid='100019598044',merchantM='09597-米灰色-M',merchantL='09597-米灰色-L';
const employeeToken='synthetic-kuaimai-inventory-employee-token-ONLY-TEST';
const identity={companyId:'123',companyName:'合成仓库公司',staffId:'456',name:'合成仓库员工'};
const warehouse={id:'10',companyId:'123',name:'合成主仓',status:1,type:0};
const sku=(id,size,code)=>({sku_id:id,sku_code:code,status:5,stock_num:9959,
  sku_attrs:[{attr_key:'颜色分类',attr_value:'米灰'},{attr_key:'尺码',attr_value:size}],sku_deliver_info:{stock_type:0}});
const product=(id,code,skus)=>({product_id:id,status:5,title:code+' 合成冬季外套',spu_code:code,attrs:[],head_imgs:[],
  desc_info:{desc:'合成当前商品资料',imgs:[]},size_chart:{enable:false},spu_deliver_info:{is_spu_range:0},skus});
const stockRow=(code=merchantM,available=0)=>{
  const sysSkuId=({'M':'12','L':'13','XL':'14','2XL':'15'})[code.split('-').at(-1)]||'12';
  return {skuOuterId:code,outerId:'09597',sysItemId:'11',sysSkuId,wareHouseId:'10',availableStock:0,availableStockSum:0,lockStock:0,
    purchaseNum:999,presellNum:999,virtualStock:999,detail4TotalStockList:[{sysItemId:'11',sysSkuId,warehouseId:'10',availableNum:available,totalNum:available,lockNum:0}]};
};

// Full app, genuine callback ingestion and outbound queue; every external
// request is intercepted. Tokens, products, staff and warehouses are synthetic.
async function fixture(t,{configured=true,dbPath=':memory:',persisted,resume=false}={}){
  let serial=0;const backing=persisted||{channels:{},employee:configured?{accessToken:employeeToken,erpUrl:'https://erpa.superboss.cc/',identity,verifiedAt:now()}:null};
  const calls=[],erpCalls=[],sent=[],unexpected=[];
  const products=new Map([[pid,product(pid,'09597',[sku('32001','M',merchantM),sku('32002','L',merchantL)])],
    [otherPid,product(otherPid,'09598',[sku('33001','M','09598-米灰色-M')])]]);
  const state={warehouses:[warehouse],stockPayload:{result:1,suc:true,data:{list:[stockRow()]}},identityPayload:{result:1,data:identity}};
  const app=createApp({dbPath,seed:false,apiKey:'',wechatDebounceMs:1_000_000,
    channelSecretStore:{available:true,load:()=>backing.channels,save:value=>{backing.channels=structuredClone(value);}},
    kuaimaiEmployeeSecretStore:{available:true,load:()=>structuredClone(backing.employee),save:value=>{backing.employee=structuredClone(value);}},
    fetchImpl:async(input,options={})=>{
      const url=new URL(input),body=typeof options.body==='string'?JSON.parse(options.body):null;
      const call={host:url.hostname,path:url.pathname,body,headers:new Headers(options.headers)};calls.push(call);
      if(url.href==='https://open-cli.kuaimai.com/api/forward'){
        erpCalls.push(call);assert.equal(options.method,'POST');assert.equal(options.redirect,'error');assert.equal(call.headers.get('accessToken'),employeeToken);
        assert.equal(body.method,'GET');assert.equal(JSON.stringify(body).includes(employeeToken),false);
        if(body.path==='/user/info'&&state.erpMoved&&body.targetHost==='https://erpa.superboss.cc/')
          return Response.json({result:903,message:'请使用 https://viperp.superboss.cc'});
        assert.equal(body.targetHost,state.erpMoved?'https://viperp.superboss.cc/':'https://erpa.superboss.cc/');
        if(body.path==='/user/info')return Response.json(state.identityPayload);
        assert.equal(body.companyId,'123');
        if(body.path==='/print/warehouse/list')return Response.json({result:1,data:{list:state.warehouses}});
        if(body.path==='/item/stock/queryList'){
          const result=state.stockResponder?await state.stockResponder(call):Response.json(state.stockPayload),payload=await result.json();
          if(Array.isArray(payload.data?.list))payload.data.list=payload.data.list.map(({detail4TotalStockList,...row})=>row);
          return Response.json(payload,{status:result.status});
        }
        if(body.path==='/stock/alarm/queryListV2'){
          assert.equal(body.queryParams.pageNo,'1');assert.equal(body.queryParams.pageSize,'200');assert.equal(body.queryParams.outerIds,'09597');
          return state.alarmResponder?state.alarmResponder(call):Response.json(state.alarmPayload||state.stockPayload);
        }
        unexpected.push(body.path);assert.fail('No ERP order operation, remark write or unrelated method is allowed in this inventory fixture');
      }
      const path=url.pathname;
      if(path==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-wechat-erp-stock-token',expires_in:7200});
      if(path==='/relay/pull')return Response.json({items:[],verifiedAt:now()});
      if(path==='/relay/ack')return Response.json({ok:true});
      if(path==='/channels/ec/product/list/get')return Response.json({errcode:0,product_ids:[],total_num:0,next_key:''});
      if(path==='/channels/ec/product/get'){
        if(state.productErrorCode!==undefined)return Response.json({errcode:state.productErrorCode});
        assert.equal(body.data_type,1);assert.ok(products.has(body.product_id));return Response.json({errcode:0,product:products.get(body.product_id)});
      }
      if(path==='/channels/ec/product/stock/batchget'){
        assert.equal(body.stock_type,0);assert.equal(body.product_id.length,1);const id=body.product_id[0];assert.ok(products.has(id));
        return Response.json({errcode:0,data:{spu_stock_list:[{product_id:id,sku_stock:products.get(id).skus.map(row=>({sku_id:row.sku_id,normal_stock_num:9959,total_stock_num:9959}))}]}});
      }
      if(path==='/channels/ec/product/h5url/get')return Response.json({errcode:0,product_h5url:'https://store.weixin.qq.com/shop/a/erp-stock-'+body.product_id});
      if(path==='/channels/ec/commkf/sendmsg'){
        assert.equal(body.msg_type,'text');sent.push(body);return Response.json({errcode:0,msg_id:'synthetic-erp-stock-out-'+sent.length});
      }
      unexpected.push(url.hostname+path);assert.fail('Unexpected isolated inventory request: '+url.hostname+path);
    }});
  let closed=false;const close=async()=>{if(!closed){closed=true;await app.close();}};
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(async()=>{await close();assert.deepEqual(unexpected,[]);});
  const base='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,method='GET',value,headers={})=>{
    const response=await fetch(base+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json',...headers},
      ...(value===undefined?{}:{body:JSON.stringify(value)})});return {status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
  };
  async function shop(name){
    if(resume){const row=app.db.prepare('SELECT id FROM channel_accounts WHERE name=?').get(name);assert.ok(row);return row.id;}
    const created=await request('/accounts','POST',{platform:'wechat',name});assert.equal(created.status,201);const aid=created.data.id;
    assert.equal((await request('/wechat/'+aid+'/setup','POST',{})).status,200);
    assert.equal((await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticErpStockSecret2026',relayUrl:'https://callback.example.com'})).status,200);
    assert.equal((await request('/wechat/'+aid+'/check','POST',{})).status,200);
    assert.equal((await request('/wechat/'+aid+'/enabled','POST',{enabled:true})).status,200);return aid;
  }
  const aid=await shop('合成已绑定店'),otherAid=await shop('合成未绑定店');
  const cid=(accountId=aid)=>app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(accountId)?.conversation_id;
  const ingest=(value,accountId=aid)=>{
    app.wechat.ingest(accountId,{ToUserName:'gh_synthetic_erp_stock',FromUserName:'synthetic_erp_stock_buyer',CreateTime:Math.floor(Date.now()/1000),
      MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:'synthetic-erp-stock-in-'+(++serial),
      ...(typeof value==='string'?{msg_type:'text',text:{content:value}}:value)});return cid(accountId);
  };
  const known=(id=pid,accountId=aid)=>{
    ingest({msg_type:'product_share',product_share:{product_id:id}},accountId);
    app.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run('synthetic-erp-stock-history-'+(++serial),cid(accountId),'assistant','您想了解这款哪方面？',JSON.stringify({action:'clarify',mode:'rule'}),now());
  };
  const generate=async(text='米灰M码有现货吗，仓库库存多少？',accountId=aid)=>{
    ingest(text,accountId);await app.wechat.generate(cid(accountId));await app.wechat.sync();
    const row=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid(accountId));
    assert.ok(row);return {...row,meta:JSON.parse(row.meta)};
  };
  const bind=async(headers)=>{
    const result=await request('/erp/kuaimai/inventory','PUT',{accountId:aid,warehouseId:'10',enabled:true},headers);
    assert.equal(result.status,200,JSON.stringify(result.data));return result.data;
  };
  const inventoryCalls=()=>erpCalls.filter(call=>call.body.path==='/item/stock/queryList');
  const detailCalls=()=>erpCalls.filter(call=>call.body.path==='/stock/alarm/queryListV2');
  return {...app,close,persisted:backing,aid,otherAid,state,products,calls,erpCalls,sent,request,bind,known,generate,inventoryCalls,detailCalls};
}
function privateView(value){assert.equal(JSON.stringify(value).includes(employeeToken),false);}
function stockReply(reply){assert.equal(reply.meta.mode,'product-stock',reply.body);assert.equal(reply.meta.delivery,'sent');privateView(reply);
  if(reply.meta.kuaimaiInventory)assert.doesNotMatch(reply.body,/快麦|仓库|仙桃|一号仓库|合成主仓|合成新仓|微信|ERP|实际可用|线上|后台|锁定/i);
}

test('manual inventory probes reject merchant style codes before any platform or warehouse request',async t=>{
  const f=await fixture(t);await f.bind();const before=f.calls.length;
  const status=(await f.request('/erp/kuaimai/inventory')).data;
  for(const nativeProductId of ['02502','49921']){
    const result=await f.request('/erp/kuaimai/inventory/test','POST',{accountId:f.aid,nativeProductId});
    assert.equal(result.status,400,JSON.stringify(result.data));assert.match(result.data.error,/五位款号/);assert.match(result.data.error,/按名称或款号选择商品/);
    assert.equal(f.calls.length,before,'An ambiguous style code must not be sent as a platform product ID');privateView(result.data);
  }
  assert.deepEqual((await f.request('/erp/kuaimai/inventory')).data,status);assert.equal(f.sent.length,0);
});

test('an exact known native ID is scoped to its shop and still freshly verified even when it has five digits',async t=>{
  const f=await fixture(t);await f.bind();const nativeProductId='12345',p=product(nativeProductId,'09597',[sku('32001','M',merchantM)]);
  f.products.set(nativeProductId,p);
  const remember=accountId=>f.db.prepare('INSERT INTO wechat_products VALUES (?,?,?,?,?,?,?)').run(accountId,nativeProductId,p.title,p.spu_code,'',5,now());
  remember(f.otherAid);const before=f.calls.length;
  const foreign=await f.request('/erp/kuaimai/inventory/test','POST',{accountId:f.aid,nativeProductId});
  assert.equal(foreign.status,400);assert.equal(f.calls.length,before,'A foreign shop cache must not validate an ambiguous ID');
  remember(f.aid);const checked=await f.request('/erp/kuaimai/inventory/test','POST',{accountId:f.aid,nativeProductId});
  assert.equal(checked.status,200,JSON.stringify(checked.data));assert.equal(checked.data.complete,true);assert.equal(checked.data.nativeProductId,nativeProductId);
  assert.ok(f.calls.slice(before).some(call=>call.path==='/channels/ec/product/get'&&call.body.product_id===nativeProductId));assert.equal(f.sent.length,0);
});

test('a manual inventory product-not-found result explains product selection without blaming or invalidating warehouse authorization',async t=>{
  const f=await fixture(t);await f.bind();const before=f.erpCalls.length,status=(await f.request('/erp/kuaimai/inventory')).data;
  for(const code of [10020052,10020065]){
    f.state.productErrorCode=code;
    const result=await f.request('/erp/kuaimai/inventory/test','POST',{accountId:f.aid,nativeProductId:pid});
    assert.equal(result.status,409,JSON.stringify(result.data));assert.match(result.data.error,/当前绑定店铺的商品/);assert.match(result.data.error,/按名称或款号选择商品/);
    assert.match(result.data.error,/尚未查询仓库库存/);assert.match(result.data.error,/不能据此判断有货或无货/);assert.doesNotMatch(result.data.error,/重新验证员工授权|Token|授权已失效/);
    assert.equal(f.erpCalls.length,before,'A product verification failure must stop before any warehouse read');privateView(result.data);
    assert.deepEqual((await f.request('/erp/kuaimai/inventory')).data,status);
  }
  f.state.productErrorCode=40014;
  const credentialFailure=await f.request('/erp/kuaimai/inventory/test','POST',{accountId:f.aid,nativeProductId:pid});
  assert.equal(credentialFailure.status,502);assert.match(credentialFailure.data.error,/40014/);assert.doesNotMatch(credentialFailure.data.error,/五位款号|尚未查询仓库库存/);
  assert.equal(f.sent.length,0);
});

test('repairing the ERP address keeps the original shop and warehouse and resumes inventory reads',async t=>{
  const f=await fixture(t);await f.bind();
  const binding=()=>f.db.prepare('SELECT account_id,company_id,warehouse_id,generation FROM kuaimai_inventory_binding').get();
  const original=binding();
  f.state.erpMoved=true;
  const repair=await f.request('/erp/kuaimai/check','POST',{});
  assert.equal(repair.status,200,JSON.stringify(repair.data));
  assert.equal(repair.data.environmentRepaired,true);
  assert.deepEqual(binding(),original);
  f.state.stockPayload={result:1,suc:true,data:{list:[stockRow(merchantM,3),stockRow(merchantL,5)]}};
  const result=await f.request('/erp/kuaimai/inventory/test','POST',{accountId:f.aid,nativeProductId:pid});
  assert.equal(result.status,200,JSON.stringify(result.data));
  assert.equal(result.data.complete,true);
  assert.equal(result.data.warehouse.id,original.warehouse_id);
  assert.equal(result.data.items.find(row=>row.nativeSkuId==='32001').availableStock,3);
  assert.deepEqual(binding(),original);
  privateView(result.data);
  assert.equal(f.sent.length,0);
});

test('bound AI reads the exact native SKU merchant code and warehouse: physical zero never becomes WeChat 9959 or a dispatch promise',async t=>{
  const f=await fixture(t);await f.bind();
  f.state.stockPayload={result:1,suc:true,data:{list:[stockRow(),{...stockRow(merchantL,7),sysSkuId:'13'}]}};
  const probe=await f.request('/erp/kuaimai/inventory/test','POST',{accountId:f.aid,nativeProductId:pid});
  assert.equal(probe.status,200,JSON.stringify(probe.data));assert.equal(probe.data.accountId,f.aid);
  assert.equal(probe.data.nativeProductId,pid);assert.equal(probe.data.warehouse.id,'10');assert.equal(probe.data.complete,true);privateView(probe.data);
  assert.equal(probe.data.items.find(row=>row.nativeSkuId==='32001').availableStock,0);assert.equal(probe.data.items.find(row=>row.nativeSkuId==='32002').availableStock,7);
  assert.equal(f.sent.length,0,'A manual inventory probe does not message the buyer');
  f.state.stockPayload={result:1,suc:true,data:{list:[stockRow()]}};const before=f.inventoryCalls().length;
  f.known();const reply=await f.generate();stockReply(reply);
  assert.match(reply.body,/没有现货|暂无现货/);assert.match(reply.body,/0件/);assert.doesNotMatch(reply.body,/9959|可以立即发|今天(?:一定|保证|可以)发|明天(?:一定|保证|可以)发/);
  assert.equal(reply.meta.kuaimaiInventory.status,'verified');assert.equal(reply.meta.kuaimaiInventory.warehouseId,'10');assert.equal(reply.meta.kuaimaiInventory.companyId,'123');
  assert.deepEqual(reply.meta.kuaimaiInventory.matchingSkuIds,['32001']);assert.equal(reply.meta.kuaimaiInventory.items[0].availableStock,0);
  assert.ok(reply.meta.sources.some(row=>row.source==='kuaimai-warehouse-stock'&&row.accountId===f.aid&&row.nativeProductId===pid&&row.warehouseId==='10'));
  assert.equal(f.inventoryCalls().length,before+1);const query=f.inventoryCalls().at(-1).body.queryParams;
  assert.deepEqual(query,{pageNo:'1',pageSize:'200',skuOuterId:merchantM,warehouseIds:'10',pageType:'ITEM_STOCK'});
  assert.deepEqual(f.detailCalls().at(-1).body.queryParams,{warehouseId:'10',outerIds:'09597',pageNo:'1',pageSize:'200'});
  assert.ok(f.calls.some(call=>call.path==='/channels/ec/product/get'&&call.body.product_id===pid));
  assert.ok(f.calls.some(call=>call.path==='/channels/ec/product/stock/batchget'&&call.body.product_id[0]===pid));
  const status=await f.request('/erp/kuaimai');assert.equal(status.data.inventoryConnected,true);assert.equal(status.data.notesConnected,false);privateView(status.data);
  assert.equal(probe.data.mode,'kuaimai-inventory-test');
});

test('an unbound shop and a product lacking an official merchant SKU never borrow the bound warehouse inventory',async t=>{
  const f=await fixture(t);await f.bind();f.known(pid,f.otherAid);stockReply(await f.generate(undefined,f.otherAid));
  assert.equal(f.inventoryCalls().length,0);
  for(const row of f.products.get(pid).skus)delete row.sku_code;
  f.known();const reply=await f.generate();stockReply(reply);assert.equal(f.inventoryCalls().length,0);
  assert.doesNotMatch(reply.body,/仓库.{0,8}(?:库存为?0|无货|有现货)|快麦.{0,8}(?:库存为?0|无货|有现货)/);
  const unconfigured=await fixture(t,{configured:false});unconfigured.known();stockReply(await unconfigured.generate());
  assert.equal(unconfigured.erpCalls.length,0,'A shop without employee authorization must not call any ERP endpoint');
});

test('an unselected multi-size item asks for size before any warehouse lookup and an L reply queries only its genuine zero inventory',async t=>{
  const f=await fixture(t);await f.bind();const rows=[stockRow(),{...stockRow(merchantL),sysSkuId:'13'}];
  f.state.alarmPayload={result:1,suc:true,data:{list:rows}};
  f.state.stockResponder=call=>Response.json({result:1,suc:true,data:{list:rows.filter(row=>call.body.queryParams.skuOuterId.split(',').includes(row.skuOuterId))}});
  f.known();const first=await f.generate('这款有现货吗？');stockReply(first);assert.equal(first.meta.action,'clarify');
  assert.match(first.body,/尺码|多大码/);assert.doesNotMatch(first.body,/目前没有现货|暂无现货|库存0|0件|发货时间/);
  assert.equal(first.meta.productStock.needsSpecification,true);assert.equal(first.meta.productStock.stockVerified,false);
  assert.deepEqual(first.meta.productStock.missingDimensions,['size']);assert.deepEqual(first.meta.productStock.matchingSkuIds,[]);assert.deepEqual(first.meta.sources,[]);
  assert.equal(first.meta.kuaimaiInventory,undefined);assert.equal(f.inventoryCalls().length,0);assert.equal(f.detailCalls().length,0);
  const before=f.inventoryCalls().length,followup=await f.generate('L码');stockReply(followup);assert.equal(followup.meta.action,'answer');
  assert.match(followup.body,/L(?:码)?.*(?:没有现货|暂无现货)/);assert.deepEqual(followup.meta.kuaimaiInventory.matchingSkuIds,['32002']);
  assert.equal(followup.meta.productStock.needsSpecification,false);
  assert.equal(followup.meta.kuaimaiInventory.items[0].availableStock,0);assert.equal(followup.meta.kuaimaiInventory.warehouseId,'10');
  assert.equal(f.inventoryCalls().length,before+1);assert.equal(f.inventoryCalls().at(-1).body.queryParams.skuOuterId,merchantL);
  assert.ok(followup.meta.sources.some(row=>row.source==='kuaimai-warehouse-stock'&&row.accountId===f.aid&&row.nativeProductId===pid));
});

test('expired credentials or missing and mismatched warehouse evidence cannot turn into zero stock or reuse a previous successful result',async t=>{
  const f=await fixture(t);await f.bind();f.known();stockReply(await f.generate());
  const missing=stockRow();delete missing.detail4TotalStockList[0].availableNum;
  const wrongWarehouse=stockRow();wrongWarehouse.detail4TotalStockList[0].warehouseId='999';
  const wrongSku=stockRow();wrongSku.detail4TotalStockList[0].sysSkuId='999';
  const duplicate=stockRow();duplicate.detail4TotalStockList.push({...duplicate.detail4TotalStockList[0],availableNum:777});
  const invalid=[{result:1,suc:true,data:{list:[missing]}},
    {result:1,suc:true,data:{list:[wrongWarehouse]}},
    {result:1,suc:true,data:{list:[wrongSku]}},
    {result:1,suc:true,data:{list:[duplicate]}},
    {result:1,suc:true,data:{list:[stockRow('OTHER-PRODUCT-M')]}},
    {result:1,suc:true,data:{list:[{...stockRow(),companyId:'987'}]}},
    {result:901,message:'PRIVATE vendor '+employeeToken},
  ];
  for(const payload of invalid){
    f.state.stockPayload=payload;const before=f.inventoryCalls().length,reply=await f.generate();stockReply(reply);
    assert.equal(f.inventoryCalls().length,before+1,'Every attempt must check this response rather than reuse previous stock');
    assert.match(reply.body,/无法|未能|未确认|尚未确认|核实|暂时(?:还)?不能|暂不能/);
    assert.doesNotMatch(reply.body,/9959|仓库.{0,12}(?:库存为?0|库存.{0,3}0件|没有库存|有现货)|已查到.*(?:实物|仓库).*0/);privateView(reply);
    assert.notEqual(reply.meta.kuaimaiInventory.status,'verified');assert.deepEqual(reply.meta.kuaimaiInventory.items,[]);
    assert.equal(reply.meta.sources.some(row=>row.source==='kuaimai-warehouse-stock'),false);
    const status=await f.request('/erp/kuaimai/inventory');assert.equal(status.data.inventoryConnected,false);privateView(status.data);
  }
});

test('the warehouse detail values for all four 09597 sizes reach the probe and buyer reply despite obsolete locator zeros',async t=>{
  const f=await fixture(t);const sizes=['M','L','XL','2XL'],counts=[[1392,0,1392],[1611,0,1611],[1382,1,1383],[1028,1,1029]];
  f.products.get(pid).skus=sizes.map((size,index)=>sku(String(32001+index),size,'09597-米灰色-'+size));
  const rows=sizes.map((size,index)=>{
    const row=stockRow('09597-米灰色-'+size,counts[index][0]);Object.assign(row.detail4TotalStockList[0],{lockNum:counts[index][1],totalNum:counts[index][2]});return row;
  });
  f.state.stockPayload={result:1,suc:true,data:{list:rows}};await f.bind();
  const probe=await f.request('/erp/kuaimai/inventory/test','POST',{accountId:f.aid,nativeProductId:pid});assert.equal(probe.status,200);assert.equal(probe.data.complete,true,JSON.stringify(probe.data));
  assert.deepEqual(probe.data.items.map(row=>[row.availableStock,row.lockedStock,row.totalStock]),counts);assert.equal(f.sent.length,0);
  f.state.stockResponder=call=>Response.json({result:1,suc:true,data:{list:rows.filter(row=>call.body.queryParams.skuOuterId.split(',').includes(row.skuOuterId))}});
  f.known();const reply=await f.generate();stockReply(reply);assert.match(reply.body,/1392件/);assert.doesNotMatch(reply.body,/暂无现货|没有现货|9959/);
  assert.equal(reply.meta.kuaimaiInventory.items[0].availableStock,1392);assert.equal(reply.meta.kuaimaiInventory.items[0].totalStock,1392);
  assert.ok(reply.meta.sources.some(row=>row.source==='kuaimai-warehouse-stock'&&row.items[0].availableStock===1392));
});

test('losing permission to the real-detail endpoint cannot reuse a previous availability or the locator zero',async t=>{
  const f=await fixture(t);await f.bind();f.known();stockReply(await f.generate());
  f.state.alarmPayload={result:901,message:employeeToken};const before=f.detailCalls().length,reply=await f.generate();stockReply(reply);
  assert.equal(f.detailCalls().length,before+1);assert.match(reply.body,/不能确认|未确认|没确认/);assert.doesNotMatch(reply.body,/0件|暂无现货|目前没有现货|9959/);
  assert.notEqual(reply.meta.kuaimaiInventory.status,'verified');assert.deepEqual(reply.meta.kuaimaiInventory.items,[]);
});

test('warehouse binding verifies the employee company and cannot select a foreign warehouse or be changed by support staff',async t=>{
  const f=await fixture(t);f.state.warehouses=[warehouse,{id:'999',companyId:'987',name:'PRIVATE foreign warehouse',status:1,type:0}];
  const listed=await f.request('/erp/kuaimai/warehouses');assert.equal(listed.status,502,JSON.stringify(listed.data));privateView(listed.data);
  assert.equal(JSON.stringify(listed.data).includes('PRIVATE foreign warehouse'),false);
  const foreign=await f.request('/erp/kuaimai/inventory','PUT',{accountId:f.aid,warehouseId:'999',enabled:true});assert.equal(foreign.status,502,JSON.stringify(foreign.data));
  assert.equal(f.inventoryCalls().length,0);f.state.warehouses=[warehouse];await f.bind();
  const initial=await f.request('/access/status'),owner=await f.request('/access/setup','POST',{username:'erp_stock_owner',password:'synthetic-erp-stock-owner-password',setupToken:initial.data.setupToken});assert.equal(owner.status,201);
  const created=await f.request('/access/users','POST',{username:'erp_stock_staff',password:'synthetic-erp-stock-staff-password'},{Cookie:owner.cookie});assert.equal(created.status,201);
  const login=await f.request('/access/login','POST',{username:'erp_stock_staff',password:'synthetic-erp-stock-staff-password'});assert.equal(login.status,200);const before=f.erpCalls.length;
  for(const [path,method,body] of [['/erp/kuaimai/warehouses','GET',undefined],['/erp/kuaimai/inventory','PUT',{accountId:f.otherAid,warehouseId:'10',enabled:true}],
    ['/erp/kuaimai/inventory/test','POST',{accountId:f.aid,nativeProductId:pid}]]){
    assert.equal((await f.request(path,method,body,{Cookie:login.cookie})).status,403,path);
    assert.equal((await f.request(path,method,body)).status,401,path);
  }
  assert.equal(f.erpCalls.length,before,'Rejected staff requests must not read ERP stock or change its scope');
});

test('a process reload retains encrypted authorization and warehouse binding but requires a fresh stock read before reporting connected',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'kuaimai-stock-process-test-'));
  assert.ok(resolve(directory).startsWith(resolve(tmpdir())+sep));const dbPath=join(directory,'store.sqlite');
  const first=await fixture(t,{dbPath});t.after(()=>rmSync(directory,{recursive:true,force:true}));
  first.state.stockPayload={result:1,suc:true,data:{list:[stockRow(),{...stockRow(merchantL,7),sysSkuId:'13'}]}};
  await first.bind();const initial=await first.request('/erp/kuaimai/inventory/test','POST',{accountId:first.aid,nativeProductId:pid});assert.equal(initial.data.complete,true);
  assert.equal((await first.request('/erp/kuaimai/inventory')).data.inventoryConnected,true);await first.close();
  const restarted=await fixture(t,{dbPath,persisted:first.persisted,resume:true});
  const loaded=await restarted.request('/erp/kuaimai/inventory');assert.equal(loaded.data.accountId,first.aid);assert.equal(loaded.data.warehouse.id,'10');
  assert.equal(loaded.data.configured,true);assert.equal(loaded.data.inventoryConnected,false);privateView(loaded.data);
  assert.equal(restarted.persisted.employee.accessToken,employeeToken);assert.equal(restarted.inventoryCalls().length,0);
  restarted.state.stockPayload=first.state.stockPayload;const checked=await restarted.request('/erp/kuaimai/inventory/test','POST',{accountId:first.aid,nativeProductId:pid});
  assert.equal(checked.data.complete,true,JSON.stringify(checked.data));assert.equal((await restarted.request('/erp/kuaimai/inventory')).data.inventoryConnected,true);
  await restarted.close();
});

test('an old warehouse query failing after a successful rebind cannot clear or overwrite the new warehouse evidence',async t=>{
  const f=await fixture(t);f.state.warehouses=[warehouse,{...warehouse,id:'11',name:'合成新仓'}];await f.bind();
  let reached,release;const held=new Promise(resolve=>{reached=resolve;});
  const newRows=[stockRow(merchantM,4),stockRow(merchantL,7)].map(row=>({...row,wareHouseId:'11',detail4TotalStockList:row.detail4TotalStockList.map(detail=>({...detail,warehouseId:'11'}))}));
  f.state.stockResponder=call=>{
    if(call.body.queryParams.warehouseIds==='10'){reached();return new Promise(resolve=>{release=()=>resolve(Response.json({result:901,message:employeeToken}));});}
    assert.equal(call.body.queryParams.warehouseIds,'11');return Response.json({result:1,suc:true,data:{list:newRows}});
  };
  f.state.alarmResponder=call=>{assert.equal(call.body.queryParams.warehouseId,'11');return Response.json({result:1,suc:true,data:{list:newRows}});};
  const old=f.request('/erp/kuaimai/inventory/test','POST',{accountId:f.aid,nativeProductId:pid});await held;
  try{
    const rebound=await f.request('/erp/kuaimai/inventory','PUT',{accountId:f.aid,warehouseId:'11',enabled:true});assert.equal(rebound.status,200,JSON.stringify(rebound.data));
    const fresh=await f.request('/erp/kuaimai/inventory/test','POST',{accountId:f.aid,nativeProductId:pid});assert.equal(fresh.data.complete,true,JSON.stringify(fresh.data));
    const before=await f.request('/erp/kuaimai/inventory');assert.equal(before.data.warehouse.id,'11');assert.equal(before.data.inventoryConnected,true);
    release();const obsolete=await old;assert.equal(obsolete.data.status,'configuration-changed');assert.equal(obsolete.data.complete,false);assert.deepEqual(obsolete.data.items,[]);privateView(obsolete.data);
    const after=await f.request('/erp/kuaimai/inventory');assert.equal(after.data.warehouse.id,'11');assert.equal(after.data.inventoryConnected,true);
    assert.equal(after.data.lastSuccessAt,before.data.lastSuccessAt);assert.equal(after.data.error,'');privateView(after.data);
  }finally{release?.();await old;}
});
