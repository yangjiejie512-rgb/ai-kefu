import test from 'node:test';
import assert from 'node:assert/strict';
import {createKuaimaiInventoryClient} from '../server/erp/kuaimai-inventory-client.mjs';
import {KUAIMAI_EMPLOYEE_GATEWAY} from '../server/erp/kuaimai-employee-client.mjs';

const accessToken='synthetic-warehouse-token-secret';
const auth={accessToken,erpUrl:'https://erpa.superboss.cc/index.html#/index/',companyId:'123'};
const warehouseId='10',merchantCode='09597-米灰色-M';
const warehouse={id:warehouseId,companyId:'123',name:'主仓',status:1,type:0};
const stock={skuOuterId:merchantCode,sysItemId:'11',sysSkuId:'12',outerId:'09597',wareHouseId:warehouseId,availableStock:0,availableStockSum:0,lockStock:0,purchaseNum:0,presellNum:0,virtualStock:0};
const response=(list,extra={})=>Response.json({result:1,suc:true,data:{list,...extra}});
const quantitySource='stock.alarm.queryListV2.detail4TotalStockList';
const quantitySourcePaths=['detail4TotalStockList[].availableNum','detail4TotalStockList[].totalNum','detail4TotalStockList[].lockNum'];
const alarm=(row=stock,patch={})=>({sysItemId:row.sysItemId,sysSkuId:row.sysSkuId,outerId:row.outerId,skuOuterId:row.skuOuterId,
  detail4TotalStockList:[{sysItemId:row.sysItemId,sysSkuId:row.sysSkuId,warehouseId,availableNum:0,totalNum:0,lockNum:0,...patch}]});
function clientFixture({rows=[stock],details=rows.map(row=>alarm(row)),locatorPage={},alarmPage={},clock,observe}={}){
  return createKuaimaiInventoryClient({...(clock?{clock}:{}),fetchImpl:async(url,init)=>{
    const request=JSON.parse(init.body);observe?.(request);assert.equal(url,KUAIMAI_EMPLOYEE_GATEWAY);assert.equal(request.method,'GET');
    if(request.path==='/item/stock/queryList')return response(rows,locatorPage);
    assert.equal(request.path,'/stock/alarm/queryListV2');return response(details,alarmPage);
  }});
}
const inventory=(client,extra={})=>client.readInventory({...auth,warehouseId,merchantCodes:[merchantCode],...extra});
const warehouses=(client,extra={})=>client.readWarehouses({...auth,...extra});
function clean(error){assert.equal(JSON.stringify(Object.getOwnPropertyNames(error).map(key=>error[key])).includes(accessToken),false);return true;}

test('warehouse discovery uses the official fixed forward gateway and safe projection for both published/live envelopes',async()=>{
  for(const wrap of [list=>({list}),list=>[{list}]]){
    let calls=0;
    const client=createKuaimaiInventoryClient({fetchImpl:async(url,init)=>{
      calls++;assert.equal(url,KUAIMAI_EMPLOYEE_GATEWAY);assert.equal(init.method,'POST');assert.equal(init.credentials,'omit');assert.equal(init.redirect,'error');
      const headers=new Headers(init.headers);assert.equal(headers.get('accessToken'),accessToken);assert.equal(headers.get('Cookie'),null);assert.equal(headers.get('Authorization'),null);assert.equal(headers.get('Content-Type'),'application/json');
      assert.deepEqual(JSON.parse(init.body),{targetHost:'https://erpa.superboss.cc/',method:'GET',path:'/print/warehouse/list',queryParams:{pageNo:'1',pageSize:'200'},companyId:'123'});
      assert.equal(init.body.includes(accessToken),false);
      return Response.json({result:1,data:wrap([{...warehouse,extraInfo:{secretKey:accessToken},contactPhone:'private'}]),privateEcho:accessToken});
    }});
    assert.deepEqual(await warehouses(client),[warehouse]);assert.equal(calls,1);
  }
});

test('inventory queries only exact requested merchant codes and one bound warehouse',async()=>{
  const next='09597-米灰色-L';
  const other={...stock,skuOuterId:next,sysSkuId:'13',availableStock:0,availableStockSum:999,lockStock:999,purchaseNum:8,presellNum:9,virtualStock:10,secretKey:accessToken};
  const calls=[];
  const client=createKuaimaiInventoryClient({clock:()=>Date.parse('2026-11-30T06:00:00Z'),fetchImpl:async(url,init)=>{
    assert.equal(url,KUAIMAI_EMPLOYEE_GATEWAY);const request=JSON.parse(init.body);calls.push(request);
    if(request.path==='/item/stock/queryList'){
      assert.deepEqual(request,{targetHost:'https://erpa.superboss.cc/',method:'GET',path:'/item/stock/queryList',queryParams:{pageNo:'1',pageSize:'200',skuOuterId:merchantCode+','+next,warehouseIds:'10',pageType:'ITEM_STOCK'},companyId:'123'});
      return response([stock,other]);
    }
    assert.deepEqual(request,{targetHost:'https://erpa.superboss.cc/',method:'GET',path:'/stock/alarm/queryListV2',queryParams:{warehouseId:'10',outerIds:'09597',pageNo:'1',pageSize:'200'},companyId:'123'});
    return response([alarm(stock),alarm(other,{availableNum:-2,totalNum:5,lockNum:7})]);
  }});
  assert.deepEqual(await inventory(client,{merchantCodes:[merchantCode,next]}),{checkedAt:'2026-11-30T06:00:00.000Z',warehouseId:'10',items:[
    {merchantCode,sysItemId:'11',sysSkuId:'12',availableStock:0,totalStock:0,lockedStock:0,purchaseInTransit:null,presaleStock:null,virtualStock:null},
    {merchantCode:next,sysItemId:'11',sysSkuId:'13',availableStock:-2,totalStock:5,lockedStock:7,purchaseInTransit:null,presaleStock:null,virtualStock:null},
  ],complete:true,quantitySource,quantitySourcePaths});assert.equal(calls.length,2);
});

test('missing count columns stay unknown rather than zero and never complete an unknown available-stock lookup',async()=>{
  const client=clientFixture({details:[alarm(stock,{availableNum:undefined,totalNum:undefined,lockNum:undefined})]});
  const result=await inventory(client);assert.equal(result.complete,false);assert.deepEqual(result.items,[{merchantCode,sysItemId:'11',sysSkuId:'12',availableStock:null,totalStock:null,lockedStock:null,purchaseInTransit:null,presaleStock:null,virtualStock:null}]);
  const optional=clientFixture();
  assert.equal((await inventory(optional)).complete,true);
});

test('unknown and fuzzy merchant-code results cannot become requested SKU availability',async()=>{
  for(const code of ['09597','09597-米灰色-M-套装',' '+merchantCode,merchantCode.toLowerCase()]){
    const client=clientFixture({rows:[{...stock,skuOuterId:code,availableStock:999}]});
    const result=await inventory(client);assert.equal(result.complete,false);assert.deepEqual(result.items,[]);
  }
  const partial=clientFixture();
  const result=await inventory(partial,{merchantCodes:[merchantCode,'missing-L']});assert.equal(result.complete,false);assert.equal(result.items.length,1);
});

test('duplicate merchant codes with different identity are uncertain; stale summary quantity conflicts do not replace exact detail',async()=>{
  for(const changed of [{sysSkuId:'13'},{sysItemId:'14'}]){
    const client=clientFixture({rows:[stock,{...stock,...changed},stock]});
    const result=await inventory(client);assert.equal(result.complete,false);assert.deepEqual(result.items,[]);
  }
  const identical=clientFixture({rows:[stock,{...stock,availableStock:999}],details:[alarm()]});
  const result=await inventory(identical);assert.equal(result.complete,true);assert.equal(result.items.length,1);
});

test('cross-warehouse, cross-company and style aggregate rows are excluded, including conflicting warehouse aliases',async()=>{
  for(const changed of [{wareHouseId:'20'},{warehouseId:'20'},{companyId:'456'},{sysSkuId:0},{sysItemId:null},{sysSkuId:'bad'}]){
    const client=clientFixture({rows:[{...stock,...changed,availableStock:999}]});
    const result=await inventory(client);assert.equal(result.complete,false);assert.deepEqual(result.items,[]);
  }
  const missingWarehouse={...stock};delete missingWarehouse.wareHouseId;
  const scoped=clientFixture({rows:[missingWarehouse]});assert.equal((await inventory(scoped)).complete,true);
});

test('complete never covers a truncated page, even when the requested SKU was found',async()=>{
  for(const extra of [{hasNext:true},{hasNext:'true'},{total:201},{page:{totalPages:2}}]){
    const client=clientFixture({locatorPage:extra});assert.equal((await inventory(client)).complete,false);
  }
  const capped=clientFixture({rows:Array.from({length:200},()=>stock)});assert.equal((await inventory(capped)).complete,false);
});

test('each lookup performs a fresh read and records completion time, never reusing remote/stale timestamps',async()=>{
  let now=Date.parse('2026-11-30T06:00:00Z'),calls=0,alarms=0;
  const client=createKuaimaiInventoryClient({clock:()=>now,fetchImpl:async(_url,init)=>{calls++;now+=1000;
    return JSON.parse(init.body).path==='/item/stock/queryList'?response([stock]):response([alarm(stock,{availableNum:++alarms})],{checkedAt:'2000-01-01T00:00:00Z'});}});
  const first=await inventory(client),second=await inventory(client);
  assert.equal(calls,4);assert.equal(first.checkedAt,'2026-11-30T06:00:02.000Z');assert.equal(second.checkedAt,'2026-11-30T06:00:04.000Z');assert.equal(first.items[0].availableStock,1);assert.equal(second.items[0].availableStock,2);
});

test('integer stock strings are supported, fractional or unsafe counts remain unknown, and large IDs retain exact digits',async()=>{
  const large={...stock,sysItemId:'9007199254740993',sysSkuId:'18446744073709551615'};
  const largeClient=totalNum=>createKuaimaiInventoryClient({fetchImpl:async(_url,init)=>{
    const rows=JSON.parse(init.body).path==='/item/stock/queryList'?[large]:[alarm(large,{availableNum:'-2',totalNum,lockNum:1})];
    return new Response(JSON.stringify({result:1,suc:true,data:{list:rows}}).replace(/"(sysItemId|sysSkuId)":"(\d+)"/g,'"$1":$2'));
  }});
  const result=await inventory(largeClient(0.5));assert.equal(result.complete,false);assert.equal(result.items[0].sysItemId,'9007199254740993');assert.equal(result.items[0].sysSkuId,'18446744073709551615');assert.equal(result.items[0].availableStock,null);assert.equal(result.items[0].totalStock,null);assert.equal(result.items[0].purchaseInTransit,null);
  const negative=await inventory(largeClient('5'));assert.equal(negative.complete,true);assert.equal(negative.items[0].availableStock,-2);assert.equal(negative.items[0].totalStock,5);assert.equal(negative.items[0].lockedStock,1);
  const exponent=createKuaimaiInventoryClient({fetchImpl:async()=>new Response('{"result":1,"data":{"list":[{"sysSkuId":9.007199254740993e15}]}}')});await assert.rejects(inventory(exponent),error=>error.code==='KUAIMAI_PROTOCOL'&&clean(error));
});

test('the real four-size warehouse-detail shape overrides stale zero summaries and preserves each lock and total count',async()=>{
  const quantities=[[1392,0,1392],[1611,0,1611],[1382,1,1383],[1028,1,1029]];
  const rows=['M','L','XL','2XL'].map((size,index)=>({...stock,skuOuterId:'09597-米灰色-'+size,sysSkuId:String(12+index),availableStock:0,availableStockSum:0,lockStock:0}));
  const details=rows.map((row,index)=>alarm(row,{availableNum:quantities[index][0],lockNum:quantities[index][1],totalNum:quantities[index][2]}));
  const result=await inventory(clientFixture({rows,details}),{merchantCodes:rows.map(row=>row.skuOuterId)});
  assert.equal(result.complete,true);assert.equal(result.quantitySource,quantitySource);assert.deepEqual(result.quantitySourcePaths,quantitySourcePaths);
  assert.deepEqual(result.items.map(row=>[row.availableStock,row.lockedStock,row.totalStock]),quantities);
  const one=await inventory(clientFixture({rows:[rows[0]],details}));assert.equal(one.complete,true);assert.equal(one.items[0].availableStock,1392,'Unrequested sibling SKU rows must not replace or invalidate the exact requested SKU');
});

test('a genuine detail zero remains complete even when the obsolete summary shows a positive number',async()=>{
  const result=await inventory(clientFixture({rows:[{...stock,availableStock:9999,availableStockSum:9999}],details:[alarm()]}));
  assert.equal(result.complete,true);assert.equal(result.items[0].availableStock,0);assert.equal(result.items[0].totalStock,0);assert.equal(result.items[0].lockedStock,0);
});

test('missing, wrong-scope and conflicting real warehouse details stay unknown without a zero-summary fallback',async()=>{
  const duplicate=alarm();duplicate.detail4TotalStockList.push({...duplicate.detail4TotalStockList[0],availableNum:7});
  const malformedExtra=alarm();malformedExtra.detail4TotalStockList.push(null);
  const foreignExtra=alarm();foreignExtra.detail4TotalStockList.push({...foreignExtra.detail4TotalStockList[0],sysSkuId:'999',availableNum:777});
  const cases=[[],[{...alarm(),detail4TotalStockList:[]}],[alarm(stock,{warehouseId:'20',availableNum:777})],
    [alarm(stock,{sysSkuId:'999',availableNum:777})],[alarm(stock,{sysItemId:'999',availableNum:777})],
    [alarm(stock,{availableNum:null})],[duplicate],[alarm(),alarm(stock,{availableNum:7})],[malformedExtra],[foreignExtra]];
  for(const details of cases){
    const result=await inventory(clientFixture({rows:[{...stock,availableStock:0}],details}));assert.equal(result.complete,false,JSON.stringify(details));
    assert.equal(result.items.length,1);assert.equal(result.items[0].availableStock,null,JSON.stringify(details));
  }
});

test('alarm-page truncation and missing parent identity cannot invent quantities or guess the outer ID from a SKU string',async()=>{
  for(const alarmPage of [{hasNext:true},{total:201},{page:{totalPages:2}}]){
    const result=await inventory(clientFixture({details:[alarm(stock,{availableNum:1392})],alarmPage}));assert.equal(result.complete,false);assert.equal(result.items[0].availableStock,null);
  }
  const noParent={...stock};delete noParent.outerId;const calls=[];
  const result=await inventory(clientFixture({rows:[noParent],observe:request=>calls.push(request)}));assert.equal(result.complete,false);
  assert.equal(result.items.every(row=>row.availableStock===null),true);assert.equal(calls.some(request=>request.path==='/stock/alarm/queryListV2'),false);
});

test('permission loss during the actual warehouse-detail read is not retried or replaced by locator zero',async()=>{
  let calls=0;const client=createKuaimaiInventoryClient({fetchImpl:async(_url,init)=>{
    calls++;return JSON.parse(init.body).path==='/item/stock/queryList'?response([stock]):new Response(accessToken,{status:403});
  }});
  const result=await inventory(client);assert.equal(result.complete,false);assert.equal(result.items[0].availableStock,null);assert.equal(result.items[0].totalStock,null);
  assert.equal(JSON.stringify(result).includes(accessToken),false);assert.equal(calls,2);
});

test('warehouse company, identity, status and pagination validation cannot expose an unrelated warehouse',async()=>{
  for(const list of [[{...warehouse,companyId:'456'}],[{...warehouse,id:0}],[{...warehouse,name:accessToken}],[{...warehouse,status:'unknown'}],[warehouse,warehouse]]){
    const client=createKuaimaiInventoryClient({fetchImpl:async()=>response(list)});await assert.rejects(warehouses(client),error=>error.code==='KUAIMAI_PROTOCOL'&&clean(error));
  }
  const paged=createKuaimaiInventoryClient({fetchImpl:async()=>response([warehouse],{hasNext:true})});await assert.rejects(warehouses(paged),error=>error.code==='KUAIMAI_PROTOCOL');
});

test('invalid credentials, hosts, company, warehouse and broad/faulty code queries never reach the gateway',async()=>{
  const client=createKuaimaiInventoryClient({fetchImpl:()=>assert.fail('invalid input must not reach network')});
  for(const extra of [{accessToken:''},{accessToken:accessToken+'\n'},{erpUrl:'https://erpa.superboss.cc.evil.example/'},{companyId:'bad'},{warehouseId:'0'},{merchantCodes:[]},{merchantCodes:['09597,M']},{merchantCodes:[' '+merchantCode]},{merchantCodes:Array(51).fill(merchantCode)}])await assert.rejects(inventory(client,extra),error=>error.status===400&&clean(error));
});

for(const [result,code]of [[901,'KUAIMAI_AUTH_EXPIRED'],[903,'KUAIMAI_WRONG_ENVIRONMENT']])test('official result '+result+' is sanitized and never retried or redirected',async()=>{
  let calls=0;const client=createKuaimaiInventoryClient({fetchImpl:async()=>{calls++;return Response.json({result,message:accessToken+' https://evil.example/'});}});
  await assert.rejects(inventory(client),error=>error.code===code&&clean(error));assert.equal(calls,1);
});

for(const [status,code]of [[401,'KUAIMAI_AUTH_EXPIRED'],[403,'KUAIMAI_PERMISSION'],[429,'KUAIMAI_UNAVAILABLE'],[503,'KUAIMAI_UNAVAILABLE'],[302,'KUAIMAI_PROTOCOL']])test('HTTP '+status+' is static, bounded and has no retry',async()=>{
  let calls=0;const client=createKuaimaiInventoryClient({fetchImpl:async()=>{calls++;return new Response(accessToken,{status,headers:{Location:'https://evil.example/'}});}});
  await assert.rejects(inventory(client),error=>error.code===code&&clean(error));assert.equal(calls,1);
});

test('malformed/unsuccessful/oversized bodies and credential echoes cannot escape through normalized output',async()=>{
  for(const fetchImpl of [async()=>new Response(accessToken),async()=>response([stock],{padding:'x'.repeat(3000)}),async()=>Response.json({result:1,suc:false,data:{list:[stock]},message:accessToken}),async()=>{throw Error(accessToken);}]){
    const client=createKuaimaiInventoryClient({fetchImpl,maxResponseBytes:1024});
    await assert.rejects(inventory(client),error=>clean(error));
  }
  const echo=createKuaimaiInventoryClient({fetchImpl:async()=>response([{...stock,sysItemId:accessToken}])});
  const result=await inventory(echo);assert.equal(JSON.stringify(result).includes(accessToken),false);assert.equal(result.complete,false);
});

test('stalled fetch and body reads obey timeout even if cancellation never resolves',async()=>{
  for(const body of [false,true]){
    let calls=0;const client=createKuaimaiInventoryClient({timeoutMs:20,fetchImpl:async()=>{calls++;return body?new Response(new ReadableStream({pull(){return new Promise(()=>{});},cancel(){return new Promise(()=>{});}})):new Promise(()=>{});}});
    await assert.rejects(inventory(client),error=>error.code==='KUAIMAI_UNAVAILABLE'&&clean(error));assert.equal(calls,1);
  }
});

test('caller cancellation is supported and performs no request if already aborted',async()=>{
  const controller=new AbortController();controller.abort();
  const client=createKuaimaiInventoryClient({fetchImpl:()=>assert.fail('already cancelled request must not start')});await assert.rejects(inventory(client,{signal:controller.signal}),error=>error.code==='KUAIMAI_UNAVAILABLE');
});
