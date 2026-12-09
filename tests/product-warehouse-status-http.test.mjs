import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';

const pid='10001668552395';
const employeeToken='synthetic-product-warehouse-employee-token-ONLY-TEST';
const identity={companyId:'123',companyName:'合成库存公司',staffId:'456',name:'合成库存员工'};
const warehouse={id:'10',companyId:'123',name:'合成发货仓',status:1,type:0};
const createSku=(index,color,size,stockType=0)=>({sku_id:String(30001+index),sku_code:'02502-'+color+'-'+size,status:5,stock_num:9959,
  sku_attrs:[{attr_key:'颜色分类',attr_value:color},{attr_key:'尺码',attr_value:size}],
  sku_deliver_info:{stock_type:stockType,...(stockType===1?{full_payment_presale_delivery_type:0,full_payment_presale_delivery_time:7}:{})}});

// Every external endpoint is intercepted. This fixture cannot contact real
// buyers, warehouses, model providers or financial endpoints.
async function fixture(t){
  const skus=[createSku(0,'浅灰色','M(90-110斤)'),createSku(1,'浅灰色','L(110-130斤)',1),
    createSku(2,'浅灰色','XL(130-150斤)'),createSku(3,'深灰色【加绒加厚】','M(90-110斤)')];
  const state={product:{product_id:pid,status:5,title:'02502 合成冬季裤子',spu_code:'02502',head_imgs:[],attrs:[],
    desc_info:{desc:'合成商品资料',imgs:[]},size_chart:{enable:false},spu_deliver_info:{is_spu_range:0},skus},
    quantities:new Map(skus.map((sku,index)=>[sku.sku_code,[6,0,-2,8][index]])),alarmTransform:null,onAlarm:null};
  const calls=[],sent=[];let secrets={};
  const app=createApp({dbPath:':memory:',seed:false,apiKey:'',wechatDebounceMs:1_000_000,
    channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},
    kuaimaiEmployeeSecretStore:{available:true,load:()=>({accessToken:employeeToken,erpUrl:'https://erpa.superboss.cc/',identity,verifiedAt:new Date().toISOString()}),save:()=>{}},
    fetchImpl:async(input,options={})=>{
      const url=new URL(input),body=typeof options.body==='string'?JSON.parse(options.body):null;
      calls.push({path:url.pathname,body});
      if(url.href==='https://open-cli.kuaimai.com/api/forward'){
        assert.equal(body.method,'GET');
        if(body.path==='/user/info')return Response.json({result:1,data:identity});
        assert.equal(body.companyId,'123');
        if(body.path==='/print/warehouse/list')return Response.json({result:1,data:{list:[warehouse]}});
        const locator=sku=>({skuOuterId:sku.sku_code,outerId:'02502',sysItemId:'11',sysSkuId:sku.sku_id,wareHouseId:'10',availableStock:9999});
        if(body.path==='/item/stock/queryList'){
          assert.equal(body.queryParams.warehouseIds,'10');
          const codes=body.queryParams.skuOuterId.split(',');assert.ok(codes.length<=50);
          return Response.json({result:1,suc:true,data:{list:state.product.skus.filter(sku=>codes.includes(sku.sku_code)).map(locator)}});
        }
        if(body.path==='/stock/alarm/queryListV2'){
          assert.equal(body.queryParams.warehouseId,'10');
          await state.onAlarm?.();
          const rows=state.product.skus.map(sku=>{
            const available=state.quantities.get(sku.sku_code)??0;
            return {...locator(sku),detail4TotalStockList:[{sysItemId:'11',sysSkuId:sku.sku_id,warehouseId:'10',
              availableNum:available,totalNum:Math.max(0,available),lockNum:Math.max(0,-available)}]};
          });
          return Response.json(state.alarmTransform?state.alarmTransform(rows):{result:1,suc:true,data:{list:rows}});
        }
        assert.fail('Unexpected ERP operation in read-only product stock fixture: '+body.path);
      }
      if(url.pathname==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-product-warehouse-platform-token',expires_in:7200});
      if(url.pathname==='/channels/ec/product/get'){
        assert.equal(body.product_id,pid);assert.equal(body.data_type,1);
        return Response.json({errcode:0,product:structuredClone(state.product)});
      }
      if(url.pathname==='/channels/ec/product/stock/batchget')return Response.json({errcode:0,data:{spu_stock_list:[{
        product_id:pid,sku_stock:state.product.skus.map(sku=>({sku_id:sku.sku_id,normal_stock_num:9959,total_stock_num:9959}))}]}});
      if(url.pathname==='/channels/ec/commkf/sendmsg'){sent.push(body);assert.fail('Viewing product stock must not message a buyer');}
      assert.fail('Unexpected external operation in product stock fixture: '+url.hostname+url.pathname);
    }});
  t.after(()=>app.close());app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  const localReq={headers:{host:'127.0.0.1:4317'},socket:{remoteAddress:'127.0.0.1'}};
  const owner=await app.access.setup({userId:'warehouse_owner',password:'synthetic-warehouse-password',setupToken:app.access.status(localReq).setupToken},{localTrusted:true});
  const cookie=owner.cookie.split(';')[0],base='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,method='GET',body,session=cookie)=>{
    const response=await fetch(base+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json',...(session?{Cookie:session}:{})},
      ...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0],cache:response.headers.get('cache-control')};
  };
  const shop=async(name)=>{
    const created=await request('/accounts','POST',{platform:'wechat',name});assert.equal(created.status,201);
    const aid=created.data.id;
    assert.equal((await request('/wechat/'+aid+'/setup','POST',{})).status,200);
    assert.equal((await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticWarehouseDetailSecret',relayUrl:'https://callback.example.com'})).status,200);
    return aid;
  };
  const aid=await shop('合成绑定店'),otherAid=await shop('合成未绑定店');
  assert.equal((await request('/erp/kuaimai/inventory','PUT',{accountId:aid,warehouseId:'10',enabled:true})).status,200);
  const staff=async()=>{
    const user=await request('/access/users','POST',{userId:'warehouse_staff',password:'synthetic-warehouse-staff-password'});assert.equal(user.status,201);
    const logged=await request('/access/login','POST',{userId:'warehouse_staff',password:'synthetic-warehouse-staff-password'});assert.equal(logged.status,200);
    return {id:user.data.id,cookie:logged.cookie};
  };
  const path='/wechat/'+aid+'/product-stock-status/'+pid;
  const inventoryCalls=()=>calls.filter(call=>call.body?.path==='/item/stock/queryList');
  return {...app,owner:owner.user,state,calls,sent,request,staff,aid,otherAid,path,inventoryCalls};
}
const assertPrivate=value=>{
  const raw=JSON.stringify(value);
  for(const secret of [employeeToken,'synthetic-product-warehouse-platform-token','syntheticWarehouseDetailSecret'])assert.equal(raw.includes(secret),false);
};
const assertUnknown=value=>{
  assert.notEqual(value.complete,true);
  for(const row of value.rows||[]){assert.equal(row.availableStock,null);assert.equal(row.lockedStock,null);assert.equal(row.totalStock,null);assert.equal(row.status.code,'unverified');}
};

test('active staff see exact color-size warehouse rows, separate WeChat presale, and no messages are sent',async t=>{
  const f=await fixture(t),staff=await f.staff(),response=await f.request(f.path,'GET',undefined,staff.cookie);
  assert.equal(response.status,200);assert.equal(response.cache,'no-store');const value=response.data;
  assert.equal(value.accountId,f.aid);assert.equal(value.productId,pid);assert.equal(value.warehouse.id,'10');assert.equal(value.complete,true);
  assert.equal(value.rows.length,4);assert.deepEqual(value.rows.map(row=>row.availableStock),[6,0,-2,8]);
  assert.deepEqual(value.rows.map(row=>row.status.code),['in-stock','out-of-stock','oversold','in-stock']);
  assert.equal(value.rows[0].size,'M(90-110斤)');assert.equal(value.rows[3].size,'M(90-110斤)');
  assert.equal(value.rows[0].color,'浅灰色');assert.equal(value.rows[3].color,'深灰色【加绒加厚】');
  assert.equal(value.rows[1].salesType.code,'presale');assert.equal(value.rows[1].salesType.source,'wechat-fulfilment');
  assert.match(value.rows[1].salesType.label,/预售/);assert.equal(value.summary.code,'mixed');assertPrivate(value);
  assert.equal(f.sent.length,0);assert.equal(f.db.prepare('SELECT count(*) AS n FROM messages').get().n,0);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM wechat_outbox').get().n,0);
});

test('each request rereads actual quantities and never substitutes online or locator stock',async t=>{
  const f=await fixture(t),code=f.state.product.skus[0].sku_code;
  for(const available of [6,0,-3]){
    f.state.quantities.set(code,available);const response=await f.request(f.path);assert.equal(response.status,200);
    assert.equal(response.data.rows[0].availableStock,available);assert.notEqual(response.data.rows[0].availableStock,9959);
    assert.notEqual(response.data.rows[0].availableStock,9999);assertPrivate(response.data);
  }
  assert.equal(f.inventoryCalls().length,3);assert.equal(f.sent.length,0);
});

test('an unbound shop cannot borrow another shop warehouse quantities',async t=>{
  const f=await fixture(t),before=f.inventoryCalls().length;
  const response=await f.request('/wechat/'+f.otherAid+'/product-stock-status/'+pid);
  assert.equal(response.status,200);assert.equal(response.data.accountId,f.otherAid);assertUnknown(response.data);
  assert.equal(response.data.warehouse,null);assert.equal(f.inventoryCalls().length,before);assertPrivate(response.data);
});

test('missing exact warehouse evidence and expired authorization clear prior verified quantities',async t=>{
  const f=await fixture(t);assert.equal((await f.request(f.path)).data.rows[0].availableStock,6);
  const malformed=rows=>{delete rows[0].detail4TotalStockList[0].availableNum;return {result:1,suc:true,data:{list:rows}};};
  const foreign=rows=>{rows[0].detail4TotalStockList[0].warehouseId='999';return {result:1,suc:true,data:{list:rows}};};
  for(const transform of [malformed,foreign,()=>({result:901,message:'PRIVATE '+employeeToken})]){
    f.state.alarmTransform=transform;const response=await f.request(f.path);assert.equal(response.status,200);assertUnknown(response.data);assertPrivate(response.data);
  }
});

test('only active members can read stock, while ERP authorization and binding remain owner-only',async t=>{
  const f=await fixture(t),before=f.calls.length;
  assert.equal((await f.request(f.path,'GET',undefined,'')).status,401);assert.equal(f.calls.length,before);
  const pending=await f.request('/access/register','POST',{userId:'warehouse_pending',password:'synthetic-warehouse-pending-password'});
  assert.equal(pending.status,201);assert.equal((await f.request(f.path,'GET',undefined,pending.cookie)).status,403);
  const staff=await f.staff();
  assert.equal((await f.request('/erp/kuaimai/inventory','PUT',{accountId:f.aid,warehouseId:'10',enabled:true},staff.cookie)).status,403);
  assert.equal((await f.request(f.path,'POST',{},staff.cookie)).status,403);
  assert.equal((await f.request(f.path,'GET',undefined,staff.cookie)).status,200);
  f.access.revokeInvitation(f.owner,staff.id);
  assert.ok([401,403].includes((await f.request(f.path,'GET',undefined,staff.cookie)).status));
});

test('revoking membership during a warehouse read blocks its completed response',async t=>{
  const f=await fixture(t),staff=await f.staff();
  f.state.onAlarm=()=>{f.access.revokeInvitation(f.owner,staff.id);};
  const response=await f.request(f.path,'GET',undefined,staff.cookie);
  assert.ok([401,403].includes(response.status));assert.equal(response.data.rows,undefined);assertPrivate(response.data);
});

test('changing the warehouse binding during a read discards its quantities',async t=>{
  const f=await fixture(t);
  f.state.onAlarm=async()=>{assert.equal((await f.request('/erp/kuaimai/inventory','PUT',{enabled:false})).status,200);};
  const response=await f.request(f.path);assert.equal(response.status,200);assertUnknown(response.data);assertPrivate(response.data);
});

test('more than fifty real SKU combinations are queried in safe batches and remain separate',async t=>{
  const f=await fixture(t);
  f.state.product.skus=Array.from({length:61},(_,index)=>createSku(index,'合成颜色'+index,'尺码'+index));
  f.state.quantities=new Map(f.state.product.skus.map((sku,index)=>[sku.sku_code,index]));
  const response=await f.request(f.path);assert.equal(response.status,200);assert.equal(response.data.complete,true);
  assert.equal(response.data.rows.length,61);assert.deepEqual(response.data.rows.map(row=>row.availableStock),Array.from({length:61},(_,index)=>index));
  assert.equal(f.inventoryCalls().length,2);assertPrivate(response.data);
});
