const identifier=value=>typeof value==='string'&&value.length>0&&value.length<=160&&value.trim()===value&&!/[\x00-\x20\x7f]/u.test(value)?value:Number.isSafeInteger(value)&&value>=0?String(value):null;
const quantity=value=>Number.isSafeInteger(value)?value:null;
const cleanText=value=>typeof value==='string'?value.replace(/[\x00-\x1f\x7f]/gu,' ').trim().slice(0,180):'';
const countFields=['availableStock','totalStock','lockedStock','purchaseInTransit','presaleStock','virtualStock'];

// Buyer labels keep the selected color/size and omit weight guidance already
// present in the product information. Full original labels stay in evidence.
const buyerLabel=value=>cleanText(value)
  .replace(/[（(][^()（）]{0,60}(?:斤|公斤|kg|厘米|cm)[^()（）]{0,20}[）)]/giu,'')
  .replace(/[／/]/gu,'')
  .replace(/(\d?XL|X{1,4}L|XS|S|M|L)$/iu,'$1码');

function mappedRows(inventory,selected){
  if(!Array.isArray(inventory.items)||inventory.items.length>1000)return null;
  const rows=[],erpKeys=new Set();
  for(const nativeSkuId of selected){
    const matches=inventory.items.filter(row=>identifier(row?.nativeSkuId)===nativeSkuId);
    if(matches.length!==1)return null;
    const row=matches[0],sysItemId=identifier(row.sysItemId),sysSkuId=identifier(row.sysSkuId),merchantCode=cleanText(row.merchantCode);
    if(!sysItemId||!sysSkuId||!merchantCode||quantity(row.availableStock)===null)return null;
    const erpKey=sysItemId+':'+sysSkuId;
    if(erpKeys.has(erpKey))return null;
    erpKeys.add(erpKey);
    rows.push({nativeSkuId,merchantCode,sysItemId,sysSkuId,label:cleanText(row.label),...Object.fromEntries(countFields.map(key=>[key,quantity(row[key])]))});
  }
  return rows;
}

// This decorates an already verified WeChat stock answer. It performs no lookup
// or mutation and never upgrades online stock into warehouse stock evidence.
export function attachKuaimaiStockResult({result,inventory,warehouse,accountId,nativeProductId,clock=()=>Date.now()}={}){
  if(result?.mode!=='product-stock'||result.productStock?.needsSpecification===true||inventory?.status==='not-configured')return result;
  const onlineSource=result.sources?.find(source=>source?.source==='wechat-product-stock'&&source.accountId===accountId&&source.nativeProductId===nativeProductId);
  if(!accountId||!nativeProductId||!onlineSource||!['answer','clarify'].includes(result.action))return result;
  const selected=Array.isArray(result.productStock?.matchingSkuIds)?result.productStock.matchingSkuIds.map(identifier):[];
  const selectedValid=selected.length>0&&selected.length<=200&&selected.every(Boolean)&&new Set(selected).size===selected.length;
  const companyId=identifier(warehouse?.companyId),warehouseId=identifier(warehouse?.id);
  const stamp=typeof inventory?.checkedAt==='string'?Date.parse(inventory.checkedAt):NaN,age=clock()-stamp;
  let status=inventory?.status==='unmapped'?'unmapped':'unavailable',reason='unavailable',rows=null;
  if(inventory?.status==='verified'){
    if(inventory.accountId!==accountId)reason='account-mismatch';
    else if(inventory.nativeProductId!==nativeProductId)reason='product-mismatch';
    else if(!companyId||identifier(inventory.companyId)!==companyId)reason='company-mismatch';
    else if(!warehouseId||identifier(inventory.warehouseId)!==warehouseId)reason='warehouse-mismatch';
    else if(!Number.isFinite(age)||age<0||age>60000)reason='stale';
    else if(inventory.complete!==true)reason='incomplete';
    else if(!selectedValid||!(rows=mappedRows(inventory,selected))){status='unmapped';reason='sku-mapping';}
    else{status='verified';reason=null;}
  }
  const originalReply=result.kuaimaiInventory?.onlineReply||result.reply||'';
  const english=result.language==='en'||!/[\p{Script=Han}]/u.test(originalReply)&&/\b(?:stock|inventory|option|preorder|item)\b/i.test(originalReply);
  const warehouseName=cleanText(warehouse?.name)||(english?'selected warehouse':'所选仓库');
  const missing=[...new Set((result.productStock?.missingDimensions||[]).filter(value=>['color','size'].includes(value)))];
  const sourceCounts=[...String(onlineSource.body||'').matchAll(/线上通用可售库存[：:]\s*(\d+)/gu)].map(match=>Number(match[1]));
  const onlineZero=result.productStock?.stockVerified===true&&sourceCounts.length>0&&sourceCounts.every(value=>value===0);
  const salesTypes=[...String(onlineSource.body||'').matchAll(/；库存类型：([^；\n]+)/gu)].map(match=>match[1]);
  const allPresale=salesTypes.length>0&&salesTypes.every(value=>value==='预售'),somePresale=salesTypes.includes('预售');
  const quantityAsked=/(?:库存|庫存|可用|现货|現貨|还剩|還剩|剩余|剩餘).{0,8}(?:多少|几|幾|数量|數量)|(?:多少|几|幾).{0,5}(?:件|条|條|套|库存|庫存)|\b(?:how many|stock quantity|inventory count)\b/i.test(result.clarification?.question||'');
  const dispatchAsked=result.productStock?.inquiry==='dispatch';
  const restockAsked=result.productStock?.restockInquiry===true;
  const policyText=result.productStock?.dispatchRuleVerified===true&&dispatchAsked
    ?/后台当前预售时效设置为“([^”]{1,500})”/u.exec(originalReply)?.[1]:null;
  const verifiedPolicy=policyText&&String(onlineSource.body||'').includes('后台预售时效：'+policyText)?policyText:null;
  const policy=verifiedPolicy?`这款是预售，页面标注${verifiedPolicy}。`:allPresale?(english?'This item is sold on preorder.':'这款目前按预售方式销售。'):somePresale?(english?'Some options are sold on preorder.':'部分规格为预售。'):'';
  const dispatch=restockAsked?(english?'The restock arrival date has not been confirmed yet.':'补货到货日期还没确认。')
    :dispatchAsked?(english?'The dispatch date has not been confirmed yet.':'具体发货时间还没确认。'):'';
  const allUnavailable=status==='verified'&&rows.every(row=>row.availableStock<=0);
  const ask=missing.length&&!allUnavailable?(english?`Which ${missing.join(' and ')} would you like?`:`您想要哪个${missing.map(value=>value==='color'?'颜色':'尺码').join('和')}？`):'';
  const metadata={status,accountId,nativeProductId,checkedAt:Number.isFinite(stamp)?inventory.checkedAt:null,companyId,warehouseId,matchingSkuIds:selectedValid?selected:[],complete:status==='verified',items:status==='verified'?rows:[],quantitySource:status==='verified'?inventory.quantitySource||null:null,quantitySourcePaths:status==='verified'?inventory.quantitySourcePaths||[]:[],onlineReply:originalReply,...(reason?{reason}:{})};
  const sources=(result.sources||[]).filter(source=>source?.source!=='kuaimai-warehouse-stock');
  let reply;
  if(status!=='verified'){
    reply=[english?'I cannot confirm availability for this option yet.':'暂时还不能确认这个规格有没有现货。',policy,dispatch,ask].filter(Boolean).join(english?' ':'');
  }else{
    const details=rows.map((row,index)=>{
      const label=buyerLabel(row.label)||(english?`Option ${index+1}`:rows.length===1?'这个规格':`规格${index+1}`);
      if(quantityAsked){
        const count=Math.max(0,row.availableStock);
        return english?`${label}: ${count} available${count===0?', currently out of stock':''}`:`${label}可用库存${count}件${count===0?'，目前暂无现货':''}`;
      }
      const available=english?'in stock':somePresale?'有库存':'有现货';
      return english?`${label} is ${row.availableStock>0?'in stock':'currently out of stock'}`:`${label}目前${row.availableStock>0?available:'暂无现货'}`;
    });
    let stockLine=details.join(english?'; ':'；')+(english?'.':'。');
    if(allUnavailable&&!quantityAsked&&rows.length>1){
      const colors=rows.map(row=>row.label?.includes('／')?buyerLabel(row.label.split('／')[0]):null);
      const color=colors[0]&&colors.every(value=>value===colors[0])?colors[0]:'';
      stockLine=english?'These options are currently out of stock.':color?`这款${color}目前暂无现货。`:'所问规格目前暂无现货。';
    }
    const purchase=onlineZero&&rows.some(row=>row.availableStock>0)?(english?'Whether it can currently be ordered has not been confirmed.':'目前能否下单还需要确认。'):'';
    reply=[stockLine,policy,purchase,dispatch,ask].filter(Boolean).join(english?' ':'');
    const body=rows.map((row,index)=>(row.label||`规格${index+1}`)+'；'+countFields.map(key=>key+'：'+(row[key]??'未返回')).join('；')).join('\n');
    sources.push({id:`kuaimai-stock:${accountId}:${nativeProductId}:${warehouseId}`,source:'kuaimai-warehouse-stock',accountId,nativeProductId,companyId,warehouseId,warehouseName,checkedAt:inventory.checkedAt,title:'快麦仓库实际库存',body:body+'\n仅表示本次查询的所选仓库和规格库存，不构成配货、出库、补货或发货日期承诺。',matchingSkuIds:selected,complete:true,items:rows,quantitySource:inventory.quantitySource||null,quantitySourcePaths:inventory.quantitySourcePaths||[]});
  }
  // Keep the existing product identity and pending question, and ask only for
  // the unresolved dimensions, rather than requesting the same product again.
  const action=ask?'clarify':'answer';
  return {...result,reply,action,knowledgeCoverage:ask?'needs-buyer-info':'complete',sources,kuaimaiInventory:metadata};
}

export const applyKuaimaiStockReply=attachKuaimaiStockResult;
