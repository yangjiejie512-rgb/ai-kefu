// Read-only product-detail projection. Storefront fulfilment settings and
// warehouse book quantities remain separate facts, with separate sources.
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const text=value=>typeof value==='string'&&value.trim()&&value.length<=300&&!/[\x00-\x1f\x7f]/u.test(value)?value.trim():null;
const identifier=value=>typeof value==='string'&&/^\d{1,32}$/u.test(value)?value:null;
const warehouseIdentifier=value=>typeof value==='string'&&/^[1-9]\d{0,31}$/u.test(value)?value:null;
const quantity=value=>Number.isSafeInteger(value)?value:null;
const SOURCE='stock.alarm.queryListV2.detail4TotalStockList';
const PATHS=['detail4TotalStockList[].availableNum','detail4TotalStockList[].totalNum','detail4TotalStockList[].lockNum'];
const MAX_SKUS=200,BATCH_SIZE=50,MAX_AGE=60000;
const unknown=()=>({code:'unverified',label:'库存未核实'});
const messages={
  'not-configured':'当前店铺未绑定可用仓库，库存未核实。',
  'authorization-unavailable':'仓库授权暂不可用，库存未核实。',
  'warehouse-unavailable':'绑定仓库当前不可查询，库存未核实。',
  'configuration-changed':'查询期间商品、仓库配置或授权已更新，请刷新重查。',
  unmapped:'商品规格与仓库编码未能完整对应，库存未核实。',
  incomplete:'仓库未返回完整且一一对应的规格库存，库存未核实。',
  unavailable:'仓库库存暂时无法核实，请刷新重查。',
  'product-unavailable':'当前商品规格资料尚未核实，请重新读取商品。',
};
function meta(value){try{return typeof value==='string'?JSON.parse(value):value;}catch{return null;}}
function fresh(value,at,startedAt){
  const stamp=typeof value==='string'?Date.parse(value):NaN;
  return Number.isFinite(stamp)&&Number.isSafeInteger(at)&&at>=stamp&&at-stamp<=MAX_AGE&&stamp>=startedAt-2000;
}
function attributes(sku){
  if(!Array.isArray(sku?.attrs)||!sku.attrs.length||sku.attrs.length>20)return null;
  const attrs=sku.attrs.map(attr=>({name:text(attr?.name),value:text(attr?.value)}));
  return attrs.every(attr=>attr.name&&attr.value)&&new Set(attrs.map(attr=>attr.name)).size===attrs.length?attrs:null;
}
function dimension(attrs,pattern){
  const matches=[...new Set(attrs.filter(attr=>pattern.test(attr.name)).map(attr=>attr.value))];
  return matches.length===1?matches[0]:null;
}
function salesType(sku){
  if(sku?.stockType===1)return {code:'presale',label:'预售',source:'wechat-fulfilment'};
  if(sku?.stockType===0)return {code:'spot',label:'现货销售',source:'wechat-fulfilment'};
  return {code:'unknown',label:'销售类型未核实',source:'wechat-fulfilment'};
}
function rowOf(sku){
  const attrs=attributes(sku)||[];
  return {skuId:identifier(sku?.id),color:dimension(attrs,/^(?:颜色(?:分类)?|顏色(?:分類)?|colou?r)$/iu),
    size:dimension(attrs,/^(?:尺码|尺碼|码数|碼數|尺寸|size)$/iu),
    label:attrs.map(attr=>attr.value).join('／')||'规格未提供',merchantCode:text(sku?.merchantCode),
    availableStock:null,lockedStock:null,totalStock:null,status:unknown(),salesType:salesType(sku)};
}
function stockStatus(available){
  if(available>0)return {code:'in-stock',label:'现货'};
  if(available<0)return {code:'oversold',label:'超卖'};
  return {code:'out-of-stock',label:'暂无现货'};
}
function summary(rows){
  const codes=new Set(rows.map(row=>row.status.code));
  if(codes.size===1)return {...rows[0].status};
  return {code:'mixed',label:codes.has('in-stock')?'部分规格有现货':'各规格库存状态不同'};
}

export function createProductWarehouseStatus({readProduct,readInventory,clock=()=>Date.now()}={}){
  if(typeof readProduct!=='function'||typeof readInventory!=='function'||typeof clock!=='function')throw new TypeError('Invalid product warehouse status configuration');
  async function read(accountId,productId){
    const startedAt=clock();let card,rows=[],warehouse=null;
    const response=(status='unavailable',extraWarnings=[])=>({accountId,productId,checkedAt:new Date(clock()).toISOString(),
      warehouse:['configuration-changed','not-configured'].includes(status)?null:warehouse,
      status,complete:false,summary:unknown(),rows:rows.map(row=>({...row,availableStock:null,lockedStock:null,totalStock:null,status:unknown(),
        ...(status==='configuration-changed'?{salesType:{code:'unknown',label:'销售类型未核实',source:'wechat-fulfilment'}}:{})})),
      warnings:[messages[status]||messages.unavailable,...extraWarnings]});
    if(!text(accountId)||!identifier(productId))return response('product-unavailable');
    try{card=await readProduct(accountId,productId);}catch{return response('product-unavailable');}
    const current=()=>typeof card?.isCurrent!=='function'||card.isCurrent();
    if(!object(card)||card.accountId!==accountId||card.id!==productId||card.status!==5||!current()
      ||card.officialProduct?.accountId!==accountId||card.officialProduct?.nativeProductId!==productId
      ||card.officialProduct?.status!==5||card.officialProduct?.dataType!==1
      ||!fresh(card.officialProduct.fetchedAt,clock(),startedAt))return response('product-unavailable');
    const sources=(Array.isArray(card.officialProductEvidence)?card.officialProductEvidence:[card.officialProductEvidence]).map(meta)
      .filter(source=>object(source)&&source.source==='wechat-official-online-product'&&source.accountId===accountId
        &&source.nativeProductId===productId&&source.status===5&&source.dataType===1&&fresh(source.fetchedAt,clock(),startedAt));
    if(sources.length!==1)return response('product-unavailable');
    const inventory=sources[0].inventory;
    if(!object(inventory)||inventory.scope!=='wechat-online-stock'||!Array.isArray(inventory.skus)
      ||!inventory.skus.length||inventory.skus.length>MAX_SKUS)return response('product-unavailable');
    rows=inventory.skus.map(rowOf);
    if(rows.some((row,index)=>!row.skuId||!row.merchantCode||!attributes(inventory.skus[index])
      ||/[,\x00-\x1f\x7f]/u.test(row.merchantCode))
      ||new Set(rows.map(row=>row.skuId)).size!==rows.length
      ||new Set(rows.map(row=>row.merchantCode)).size!==rows.length)return response('unmapped');
    const proofs=new Map(),erpIdentities=new Set(),checkedTimes=[];let boundCompany=null,checkedAt=null;
    for(let offset=0;offset<rows.length;offset+=BATCH_SIZE){
      if(!current())return response('configuration-changed');
      const selected=rows.slice(offset,offset+BATCH_SIZE);let result;
      try{result=await readInventory({accountId,officialProduct:card.officialProduct,
        officialProductEvidence:Array.isArray(card.officialProductEvidence)?card.officialProductEvidence:[card.officialProductEvidence],
        matchingSkuIds:selected.map(row=>row.skuId)});}catch{return response('unavailable');}
      if(!current())return response('configuration-changed');
      if(!object(result))return response('unavailable');
      if(result.status!=='verified')return response(Object.hasOwn(messages,result.status)?result.status:'unavailable');
      const foundWarehouse=object(result.warehouse)&&warehouseIdentifier(result.warehouse.id)&&text(result.warehouse.name)
        &&warehouseIdentifier(result.warehouse.companyId)?{id:result.warehouse.id,name:text(result.warehouse.name)}:null;
      if(result.accountId!==accountId||result.nativeProductId!==productId||!foundWarehouse
        ||result.warehouseId!==foundWarehouse.id||result.companyId!==result.warehouse.companyId
        ||!fresh(result.checkedAt,clock(),startedAt)||result.complete!==true
        ||result.quantitySource!==SOURCE||!Array.isArray(result.quantitySourcePaths)||!PATHS.every(path=>result.quantitySourcePaths.includes(path))
        ||!Array.isArray(result.items)||result.items.length!==selected.length)return response('incomplete');
      if(warehouse&&(warehouse.id!==foundWarehouse.id||boundCompany!==result.companyId))return response('configuration-changed');
      warehouse=foundWarehouse;boundCompany=result.companyId;checkedAt=result.checkedAt;checkedTimes.push(result.checkedAt);
      for(const row of selected){
        const matches=result.items.filter(item=>object(item)&&item.nativeSkuId===row.skuId);
        if(matches.length!==1)return response('incomplete');
        const item=matches[0],sysItemId=warehouseIdentifier(item.sysItemId),sysSkuId=warehouseIdentifier(item.sysSkuId);
        if(item.merchantCode!==row.merchantCode||!sysItemId||!sysSkuId
          ||['availableStock','lockedStock','totalStock'].some(key=>quantity(item[key])===null)
          ||erpIdentities.has(sysItemId+':'+sysSkuId))return response('incomplete');
        erpIdentities.add(sysItemId+':'+sysSkuId);
        proofs.set(row.skuId,{availableStock:item.availableStock,lockedStock:item.lockedStock,totalStock:item.totalStock});
      }
    }
    const finishedAt=clock();
    if(!current()||proofs.size!==rows.length||!fresh(card.officialProduct.fetchedAt,finishedAt,startedAt)
      ||!fresh(sources[0].fetchedAt,finishedAt,startedAt)||!checkedTimes.every(value=>fresh(value,finishedAt,startedAt)))return response('configuration-changed');
    rows=rows.map(row=>({...row,...proofs.get(row.skuId),status:stockStatus(proofs.get(row.skuId).availableStock)}));
    const complete=inventory.complete===true,warnings=[];
    if(!complete)warnings.push('商品规格资料未完整核实；已列出的是已匹配规格，未列出不代表无货。');
    if(rows.some(row=>row.status.code==='oversold'))warnings.push('超卖按本次仓库实际可用库存为负判断，表示该规格存在库存缺口。');
    if(rows.some(row=>row.salesType.code==='presale'))warnings.push('预售为微信小店商品配置；仓库接口未提供预售标记，不能由零库存推断预售。');
    return {accountId,productId,checkedAt,warehouse,status:'verified',complete,
      summary:complete?summary(rows):{code:'unverified',label:'部分规格资料未完整核实'},rows,warnings};
  }
  return {read};
}
