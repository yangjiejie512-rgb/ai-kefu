import test from 'node:test';
import assert from 'node:assert/strict';
import {createProductWarehouseStatus} from '../server/product-warehouse-status.mjs';

const at=Date.parse('2026-12-05T04:00:00.000Z'),stamp=new Date(at).toISOString();
const aid='synthetic-product-stock-shop',pid='10001668552395';
const quantitySource='stock.alarm.queryListV2.detail4TotalStockList';
const quantitySourcePaths=['detail4TotalStockList[].availableNum','detail4TotalStockList[].totalNum','detail4TotalStockList[].lockNum'];
const sku=(index,patch={})=>({id:String(1000+index),merchantCode:'02502-浅灰-'+index,
  attrs:[{name:'颜色分类',value:'浅灰色【加绒加厚】'},{name:'尺码',value:index?'L(110-130斤)':'M(90-110斤)'}],stockType:0,...patch});
function fixture({skus=[sku(0),sku(1)],complete=true,respond,readProduct:read}={}){
  const calls=[];let current=true,time=at,serial=0;
  const source={source:'wechat-official-online-product',accountId:aid,nativeProductId:pid,status:5,dataType:1,fetchedAt:stamp,
    inventory:{scope:'wechat-online-stock',complete,skus}};
  const card={accountId:aid,id:pid,status:5,officialProduct:{accountId:aid,nativeProductId:pid,status:5,dataType:1,fetchedAt:stamp},
    officialProductEvidence:source,isCurrent:()=>current};
  const proof=selected=>({accountId:aid,nativeProductId:pid,companyId:'123',warehouseId:'10',warehouse:{id:'10',name:'合成主仓',companyId:'123'},
    status:'verified',complete:true,checkedAt:stamp,quantitySource,quantitySourcePaths:[...quantitySourcePaths],
    items:selected.map(id=>{const value=skus.find(item=>item.id===id),index=skus.indexOf(value);
      return {nativeSkuId:id,merchantCode:value.merchantCode,sysItemId:'11',sysSkuId:String(2000+index),availableStock:5,lockedStock:2,totalStock:7};})});
  const subject=createProductWarehouseStatus({clock:()=>time,readProduct:async(...args)=>{serial++;return read?read(card,...args):card;},
    readInventory:async input=>{calls.push(input);const result=proof(input.matchingSkuIds);return respond?respond(result,input,calls.length):result;}});
  return {subject,calls,card,source,proof,setCurrent:value=>{current=value;},setTime:value=>{time=value;},reads:()=>serial};
}

test('warehouse states use the exact color and size SKU, preserve counts, and separate WeChat presale configuration',async()=>{
  const f=fixture({skus:[sku(0,{stockType:1}),sku(1),sku(2)],respond:result=>({...result,
    items:result.items.map((row,index)=>({...row,availableStock:[5,0,-2][index],totalStock:[7,2,0][index]}))})});
  const result=await f.subject.read(aid,pid);
  assert.equal(result.status,'verified');assert.equal(result.complete,true);assert.equal(result.summary.code,'mixed');
  assert.deepEqual(result.warehouse,{id:'10',name:'合成主仓'});
  assert.deepEqual(result.rows.map(row=>row.status.code),['in-stock','out-of-stock','oversold']);
  assert.deepEqual(result.rows.map(row=>row.availableStock),[5,0,-2]);
  assert.equal(result.rows[0].color,'浅灰色【加绒加厚】');assert.equal(result.rows[0].size,'M(90-110斤)');
  assert.deepEqual(result.rows[0].salesType,{code:'presale',label:'预售',source:'wechat-fulfilment'});
  assert.ok(result.warnings.some(value=>value.includes('微信小店商品配置')));assert.ok(result.warnings.some(value=>value.includes('实际可用库存为负')));
});

test('zero warehouse stock is never inferred to be presale, nor are top-level virtual or preorder quantities warehouse facts',async()=>{
  const f=fixture({skus:[sku(0,{stockType:null})],respond:result=>({...result,
    stockType:1,presaleStock:999,items:result.items.map(row=>({...row,availableStock:0,presaleStock:999,virtualStock:999}))})});
  const result=await f.subject.read(aid,pid);
  assert.deepEqual(result.rows[0].status,{code:'out-of-stock',label:'暂无现货'});
  assert.equal(result.rows[0].salesType.code,'unknown');assert.equal(Object.hasOwn(result.rows[0],'presaleStock'),false);
});

test('every read re-queries product and warehouse rather than retaining an old successful quantity',async()=>{
  let count=0;const f=fixture({respond:result=>({...result,items:result.items.map(row=>({...row,availableStock:count?0:8}))})});
  const first=await f.subject.read(aid,pid);count++;
  const second=await f.subject.read(aid,pid);
  assert.equal(first.rows[0].availableStock,8);assert.equal(second.rows[0].availableStock,0);
  assert.equal(f.reads(),2);assert.equal(f.calls.length,2);
});

test('missing warehouse setup, authorization errors and incomplete results retain all official size rows as unknown',async()=>{
  for(const status of ['not-configured','authorization-unavailable','unavailable','incomplete']){
    const f=fixture({respond:()=>({status})});const result=await f.subject.read(aid,pid);
    assert.equal(result.status,status);assert.equal(result.complete,false);assert.equal(result.rows.length,2);
    assert.ok(result.rows.every(row=>row.status.code==='unverified'&&row.availableStock===null&&row.totalStock===null&&row.lockedStock===null));
    assert.equal(result.rows[1].size,'L(110-130斤)');
  }
});

test('all official SKUs over the ERP request limit are read in batches and merged only after complete matching',async()=>{
  const skus=Array.from({length:101},(_,index)=>sku(index));const f=fixture({skus});
  const result=await f.subject.read(aid,pid);
  assert.deepEqual(f.calls.map(call=>call.matchingSkuIds.length),[50,50,1]);assert.equal(result.rows.length,101);
  assert.equal(result.complete,true);assert.ok(result.rows.every(row=>row.status.code==='in-stock'));
  assert.deepEqual(f.calls.flatMap(call=>call.matchingSkuIds),skus.map(row=>row.id));
});

test('a failed later batch clears quantities from every row, including the earlier successful batch',async()=>{
  const f=fixture({skus:Array.from({length:51},(_,index)=>sku(index)),respond:(result,input,batch)=>batch===2?{status:'unavailable'}:result});
  const result=await f.subject.read(aid,pid);
  assert.equal(result.status,'unavailable');assert.equal(result.rows.length,51);
  assert.ok(result.rows.every(row=>row.status.code==='unverified'&&row.availableStock===null));
});

test('changing warehouse or company between batches refuses mixed warehouse quantities',async()=>{
  for(const changed of ['warehouse','company']){
    const f=fixture({skus:Array.from({length:51},(_,index)=>sku(index)),respond:(result,input,batch)=>batch===1?result:
      changed==='warehouse'?{...result,warehouseId:'20',warehouse:{id:'20',name:'合成另一仓',companyId:'123'}}:
        {...result,companyId:'999',warehouse:{...result.warehouse,companyId:'999'}}});
    const result=await f.subject.read(aid,pid);assert.equal(result.status,'configuration-changed');
    assert.ok(result.rows.every(row=>row.availableStock===null));
  }
});

test('foreign shop/product/warehouse identities, incomplete mapping and non-book quantity sources cannot be upgraded',async()=>{
  const patches=[{accountId:'other-shop'},{nativeProductId:'999'},{warehouseId:'999'},{companyId:'999'},
    {complete:false},{quantitySource:'visible-columns'},{quantitySourcePaths:[]},
    {items:[]},{checkedAt:new Date(at-60001).toISOString()},{checkedAt:new Date(at+1).toISOString()}];
  for(const patch of patches){
    const f=fixture({respond:result=>({...result,...patch})});const result=await f.subject.read(aid,pid);
    assert.notEqual(result.status,'verified');assert.ok(result.rows.every(row=>row.availableStock===null));
  }
});

test('SKU identity, merchant code, ERP SKU uniqueness and integer quantities are mandatory',async()=>{
  const transforms=[rows=>[rows[0],rows[0]],rows=>rows.map(row=>({...row,merchantCode:'wrong'})),
    rows=>rows.map(row=>({...row,sysSkuId:'2000'})),rows=>rows.map(row=>({...row,availableStock:null})),
    rows=>rows.map(row=>({...row,lockedStock:'2'})),rows=>rows.map(row=>({...row,totalStock:NaN}))];
  for(const transform of transforms){
    const f=fixture({respond:result=>({...result,items:transform(result.items)})});const result=await f.subject.read(aid,pid);
    assert.equal(result.complete,false);assert.ok(result.rows.every(row=>row.availableStock===null));
  }
});

test('duplicate ERP identities across separate batches are rejected as well',async()=>{
  const f=fixture({skus:Array.from({length:51},(_,index)=>sku(index)),respond:(result,input,batch)=>batch===1?result:
    {...result,items:result.items.map(row=>({...row,sysSkuId:'2000'}))}});
  const result=await f.subject.read(aid,pid);assert.equal(result.complete,false);assert.ok(result.rows.every(row=>row.availableStock===null));
});

test('incomplete WeChat enumeration does not erase exact warehouse evidence for listed SKUs',async()=>{
  const f=fixture({complete:false,skus:[sku(0,{stockType:null})]});const result=await f.subject.read(aid,pid);
  assert.equal(result.status,'verified');assert.equal(result.complete,false);assert.equal(result.summary.code,'unverified');
  assert.equal(result.rows[0].availableStock,5);assert.equal(result.rows[0].status.code,'in-stock');
  assert.equal(result.rows[0].salesType.code,'unknown');assert.ok(result.warnings.some(value=>value.includes('未列出不代表无货')));
});

test('wrong product-evidence identity and duplicate official SKU mappings never query a warehouse',async()=>{
  const foreign=fixture();foreign.source.accountId='foreign-shop';
  const first=await foreign.subject.read(aid,pid);assert.equal(first.rows.length,0);assert.equal(foreign.calls.length,0);
  const duplicate=fixture({skus:[sku(0),sku(0)]});const second=await duplicate.subject.read(aid,pid);
  assert.equal(second.status,'unmapped');assert.equal(second.rows.length,2);assert.equal(duplicate.calls.length,0);
});

test('a superseded interactive product read invalidates a late warehouse response',async()=>{
  let f;f=fixture({skus:[sku(0,{stockType:1})],respond:result=>{f.setCurrent(false);return result;}});
  const result=await f.subject.read(aid,pid);assert.equal(result.status,'configuration-changed');
  assert.ok(result.rows.every(row=>row.availableStock===null));
  assert.deepEqual(result.rows[0].salesType,{code:'unknown',label:'销售类型未核实',source:'wechat-fulfilment'});
});

test('snapshots older than the freshness window are not returned after a long multi-batch query',async()=>{
  let f;f=fixture({skus:Array.from({length:51},(_,index)=>sku(index)),respond:(result,input,batch)=>{
    if(batch===2)f.setTime(at+60001);return result;
  }});
  const result=await f.subject.read(aid,pid);assert.equal(result.complete,false);
  assert.ok(result.rows.every(row=>row.availableStock===null));
});

test('a fresh final batch does not hide expired earlier-batch or product evidence',async()=>{
  let f;f=fixture({skus:Array.from({length:51},(_,index)=>sku(index,{stockType:1})),respond:(result,input,batch)=>{
    if(batch===2){f.setTime(at+61000);return {...result,checkedAt:new Date(at+61000).toISOString()};}
    return result;
  }});
  const result=await f.subject.read(aid,pid);assert.equal(result.complete,false);assert.equal(result.warehouse,null);
  assert.ok(result.rows.every(row=>row.availableStock===null));
  assert.ok(result.rows.every(row=>row.salesType.code==='unknown'));
});

test('returned projections omit unrelated ERP secrets and do not mutate source product evidence',async()=>{
  const f=fixture({respond:result=>({...result,accessToken:'synthetic-never-project',items:result.items.map(row=>({...row,secret:'synthetic-never-project'}))})});
  const before=structuredClone(f.source);const result=await f.subject.read(aid,pid);
  assert.equal(JSON.stringify(result).includes('synthetic-never-project'),false);assert.deepEqual(f.source,before);
});
