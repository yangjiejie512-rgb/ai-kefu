// Merchant estimates approved in the owner's 2026-11-30 instruction. The
// approval is stored separately from live product facts and scoped to shops.
export const MERCHANT_DISPATCH_POLICY_VERSION=1;
export function approvedDispatchPolicy(accountIds,approvedAt=new Date().toISOString()){
  return {version:1,enabled:true,approvedBy:'owner',approvedAt,accountIds:[...new Set(accountIds)],presaleDays:{'15':[10,10],'10':[5,7],'7':[3,5]},spot48Hours:true};
}
const validDate=(value,now)=>Number.isFinite(Date.parse(value))&&now-Date.parse(value)>=0&&now-Date.parse(value)<=300000;
function approved(policy,accountId){
  return policy?.enabled===true&&policy.version===1&&policy.approvedBy==='owner'&&Number.isFinite(Date.parse(policy.approvedAt))
    &&Array.isArray(policy.accountIds)&&policy.accountIds.includes(accountId)
    &&JSON.stringify(policy.presaleDays)==='{"7":[3,5],"10":[5,7],"15":[10,10]}'&&policy.spot48Hours===true;
}
function presaleRule(row){
  const rule=row.dispatchRule,path=row.deliverySourcePath;
  if(row.stockType!==1||rule?.kind!=='presale'||rule.basis!=='payment'||![7,10,15].includes(rule.days)
    ||!/^product\.(?:skus\[\d+\]|spu_deliver_info)\.sku_deliver_info$/u.test(path||'')||!Array.isArray(rule.sourcePaths))return null;
  return ['stock_type','full_payment_presale_delivery_type','full_payment_presale_delivery_time'].every(name=>rule.sourcePaths.includes(path+'.'+name))?rule:null;
}
function variantScoped48(source,text){
  const clauses=text.split(/[。.!！？?；;]/u).filter(part=>part.includes('48小时'));
  for(const clause of clauses){
    // A page-wide text fragment has no exact SKU binding. Even when the named
    // option happens to match, it cannot authorize other color/size variants.
    if(/颜色|顏色|色号|色號|尺码|尺碼|码数|碼數|规格|規格|\bsku\b|[\p{Script=Han}]{1,10}色(?:款|号|號)?/iu.test(clause))return true;
    for(const row of Array.isArray(source.inventory?.skus)?source.inventory.skus:[]){
      for(const attr of Array.isArray(row?.attrs)?row.attrs:[]){
        if(typeof attr?.name!=='string'||typeof attr.value!=='string')continue;
        const value=attr.value.normalize('NFKC').replace(/[（(][^()（）]*[）)]/gu,'').replace(/\s+/gu,'');if(!value)continue;
        if(/颜色|顏色|色彩|色号|色號|color|colour/iu.test(attr.name)&&clause.includes(value))return true;
        if(/尺码|尺碼|大小|size/iu.test(attr.name)){
          const escaped=value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
          if(new RegExp('(?:^|[^A-Z0-9])'+escaped+'(?=码|碼|号|號|款|48小时|[^A-Z0-9]|$)','iu').test(clause))return true;
        }
      }
    }
    if(/(?:^|[^A-Z0-9])(?:[2-9]?XL|X{1,4}L|XS|S|M|L|均码|均碼)(?:码|碼|号|號|款)?[:：，,]?48小时/iu.test(clause))return true;
  }
  return false;
}
function explicitSpot48(source){
  if(!source.sourcePaths?.includes('product.desc_info.desc')||typeof source.description!=='string'||source.description.length>12000)return false;
  const text=source.description.normalize('NFKC').replace(/<[^>]*>/gu,'').replace(/\s+/gu,'');
  // Stock_type=0 alone never supplies a 48-hour deadline. Require the current
  // product's explicit statement and reject negatives/other timing conditions.
  return /(?:付款后|下单后|拍下后|承诺|预计|现货)?48小时(?:内)?(?:发货|发出)/u.test(text)&&!variantScoped48(source,text)
    &&!/(?:不|非|不是|不能保证|不保证|如果|假如|要是).{0,8}48小时|48小时.{0,8}(?:不发货|不发出)|预售|預售|(?:\d+|[一二三四五六七八九十]+)天(?:内|左右)?(?:发货|发出)|(?:24|72)小时(?:内)?(?:发货|发出)/u.test(text)
    &&!/(?:本款|此款|该款|这款).{0,24}(?:不适用|未承诺|尚未承诺|不保证|以.{0,12}为准)|(?:需|须|待|确认后|满\d+|部分|指定|仅限|尽量|争取|可能|模板|示例|引用).{0,70}48小时|48小时.{0,80}(?:仅适用|仅供参考|除外|确认后|才(?:能|可)|不适用|以.{0,16}为准)|节假日|工作日/u.test(text);
}
// Existing paid orders use their exact purchased SKU. A zero online count does
// not erase its explicit presale setting, and never creates a presale setting.
export function verifiedPurchasedDispatchEstimate({officialProduct,officialProductEvidence=[],accountId,matchingSkuIds,policy,warehouse,clock=()=>Date.now()}={}){
  const now=clock(),pid=officialProduct?.nativeProductId;
  if(!approved(policy,accountId)||Date.parse(policy.approvedAt)>now||officialProduct?.accountId!==accountId||officialProduct.status!==5
    ||!Array.isArray(matchingSkuIds)||matchingSkuIds.length!==1||typeof matchingSkuIds[0]!=='string')return null;
  const source=officialProductEvidence.find(row=>row?.source==='wechat-official-online-product'&&row.accountId===accountId&&row.nativeProductId===pid&&row.status===5&&row.dataType===1&&validDate(row.fetchedAt,now));
  if(source?.inventory?.scope!=='wechat-online-stock'||!Array.isArray(source.inventory.skus))return null;
  const rows=source.inventory.skus.filter(row=>row.id===matchingSkuIds[0]);if(rows.length!==1)return null;
  const row=rows[0],rule=presaleRule(row),base={version:1,accountId,nativeProductId:pid,matchingSkuIds:[row.id],approvedAt:policy.approvedAt,checkedAt:source.fetchedAt,estimate:true,basis:'payment'};
  if(rule)return {...base,kind:'presale',configuredDays:rule.days,estimateDays:[...policy.presaleDays[String(rule.days)]],sourcePaths:[...rule.sourcePaths]};
  if(row.stockType!==0||!explicitSpot48(source)||source.inventory.stockRead!==true||source.inventory.countsSource!=='batchgetstock'||source.inventory.quantityScope!=='normal'||!Number.isSafeInteger(row.stock)||row.stock<=0)return null;
  const warehouseRows=warehouse?.items?.filter(item=>item.nativeSkuId===row.id);
  if(warehouse?.status!=='verified'||warehouse.complete!==true||warehouse.accountId!==accountId||warehouse.nativeProductId!==pid
    ||!validDate(warehouse.checkedAt,now)||!Array.isArray(warehouseRows)||warehouseRows.length!==1||!Number.isSafeInteger(warehouseRows[0].availableStock)||warehouseRows[0].availableStock<=0)return null;
  return {...base,kind:'spot-48-hours',configuredHours:48,sourcePaths:['product.desc_info.desc']};
}
const optionText=value=>String(value||'').normalize('NFKC').toUpperCase().replace(/[\s\p{P}\p{S}]/gu,'');
const sizeText=value=>{const text=optionText(String(value||'').split(/[（(]/u)[0]);return /^([2-5])XL$/u.test(text)?'X'.repeat(Number(text[0]))+'L':text;};
function commonPresaleWindow(result,source,accountId,pid){
  if(result.productStock?.needsSpecification!==true||result.productStock.selectionAmbiguous!==false||source.inventory.complete!==true)return null;
  const context=result.productStock.selectionContext;
  if(context?.accountId!==accountId||context.nativeProductId!==pid||!Array.isArray(source.inventory.skus)||!source.inventory.skus.length||source.inventory.skus.length>200)return null;
  let rows=source.inventory.skus;
  if(new Set(rows.map(row=>row?.id)).size!==rows.length||rows.some(row=>typeof row?.id!=='string'||!Array.isArray(row.attrs)))return null;
  const conditions=context.confirmedSpecifications||{};
  for(const [dimension,value]of Object.entries(conditions)){
    if(!['color','size'].includes(dimension)||typeof value!=='string')return null;
    rows=rows.filter(row=>row.attrs.some(attr=>dimension==='color'?/颜色|顏色|色彩|color|colour/iu.test(attr.name)&&optionText(String(attr.value).split(/[（(【/|]/u)[0]).replace(/色$/u,'')===optionText(value).replace(/色$/u,''):/尺码|尺碼|大小|size/iu.test(attr.name)&&sizeText(attr.value)===sizeText(value)));
  }
  if(!rows.length)return null;
  const rules=rows.map(presaleRule),first=rules[0];
  return first&&rules.every(rule=>rule&&rule.days===first.days)?{days:first.days,skuIds:rows.map(row=>row.id),sourcePaths:[...new Set(rules.flatMap(rule=>rule.sourcePaths))]}:null;
}
export function applyMerchantDispatchPolicy({result,officialProduct,officialProductEvidence=[],accountId,policy,clock=()=>Date.now()}={}){
  if(!approved(policy,accountId)||result?.mode!=='product-stock'||result.productStock?.inquiry!=='dispatch'
    ||!['answer','clarify'].includes(result.action)
    ||officialProduct?.accountId!==accountId||officialProduct.status!==5)return result;
  const now=clock(),pid=officialProduct.nativeProductId;
  if(Date.parse(policy.approvedAt)>now)return result;
  const source=officialProductEvidence.find(row=>row?.source==='wechat-official-online-product'&&row.accountId===accountId&&row.nativeProductId===pid&&row.status===5&&row.dataType===1&&validDate(row.fetchedAt,now));
  if(!source||source.inventory?.scope!=='wechat-online-stock')return result;
  if(result.productStock.needsSpecification===true){
    const common=commonPresaleWindow(result,source,accountId,pid);if(!common)return result;
    const days=policy.presaleDays[String(common.days)],window=days[0]===days[1]?days[1]+'天左右':days.join('—')+'天左右';
    let reply=result.language==='en'?`This item is sold on preorder. Dispatch is expected ${days[0]===days[1]?days[1]:days.join('–')} days after payment.`:`这款是预售，预计付款后${window}发出。`;
    if(result.productStock.restockInquiry===true)reply+=result.language==='en'?' The restock arrival date remains unconfirmed.':'补货到货日期还没确认。';
    const proof={version:1,accountId,nativeProductId:pid,checkedAt:source.fetchedAt,approvedAt:policy.approvedAt,kind:'presale',configuredDays:common.days,estimateDays:days,estimate:true,scope:'matching-specifications-common-rule',matchingSkuIds:common.skuIds,specificationSelected:false};
    return {...result,reply,action:'answer',knowledgeCoverage:'complete',reason:'当前本款可匹配规格的预售付款后时效一致，仅回答共有发货窗口，不推断现货或替买家选择规格。',productStock:{...result.productStock,dispatchRuleVerified:true,dispatchDateVerified:false},merchantDispatchPolicy:proof,sources:[...(result.sources||[]),{id:'merchant-dispatch-policy:'+accountId+':common:v1',source:'merchant-approved-dispatch-policy',accountId,nativeProductId:pid,title:'当前商品共有预售发货窗口',body:reply,approvedAt:policy.approvedAt,checkedAt:source.fetchedAt,sourcePaths:common.sourcePaths}]};
  }
  if(result.productStock.stockVerified!==true)return result;
  const live=result.sources?.find(row=>row?.source==='wechat-product-stock'&&row.accountId===accountId&&row.nativeProductId===pid&&validDate(row.checkedAt||row.fetchedAt,now));
  if(!live)return result;
  const selected=result.productStock.matchingSkuIds,all=source.inventory.skus;
  if(!Array.isArray(selected)||!selected.length||new Set(selected).size!==selected.length||!Array.isArray(all))return result;
  const rows=selected.map(id=>all.filter(row=>row.id===id));
  if(rows.some(matches=>matches.length!==1))return result;
  const skus=rows.map(matches=>matches[0]);
  const rules=skus.map(presaleRule),first=rules[0];
  let mappedDays=null,spot=false,reply;
  if(first&&rules.every(rule=>rule&&rule.days===first.days)){
    mappedDays=first.days;
    reply=first.days===15?'亲，这款下单后一般10天左右发出。':first.days===10?'亲，这款预计下单后5—7天左右发出。':'亲，这款下单后最快3—5天内发出。';
  }else if(skus.every(row=>row.stockType===0&&Number.isSafeInteger(row.stock)&&row.stock>0)&&source.sourcePaths?.includes('product.desc_info.desc')&&explicitSpot48(source)){
    const warehouse=result.kuaimaiInventory;
    if(warehouse&&(warehouse.status!=='verified'||warehouse.complete!==true||!Array.isArray(warehouse.items)
      ||selected.some(id=>{const matches=warehouse.items.filter(row=>row.nativeSkuId===id);return matches.length!==1||!Number.isSafeInteger(matches[0].availableStock)||matches[0].availableStock<=0;})))return result;
    spot=true;reply='亲，这款是现货，现在拍下预计明天发出。';
  }else return result;
  if(result.language==='en')reply=spot?'This is a ready-stock item. If you order now, dispatch is expected tomorrow.':mappedDays===15?'Dispatch is usually around 10 days after you order.':mappedDays===10?'Dispatch is expected around 5–7 days after you order.':'The earliest expected dispatch window is 3–5 days after you order.';
  if(result.productStock.restockInquiry===true)reply+=result.language==='en'?' The restock arrival date remains unconfirmed.':'补货到货日期还没确认。';
  const proof={version:1,accountId,nativeProductId:pid,checkedAt:source.fetchedAt,approvedAt:policy.approvedAt,matchingSkuIds:selected,kind:spot?'spot-48-hours':'presale',...(mappedDays?{configuredDays:mappedDays,estimateDays:policy.presaleDays[String(mappedDays)]}:{configuredHours:48}),estimate:true};
  return {...result,reply,action:'answer',knowledgeCoverage:'complete',reason:'按当前同款同规格的发货设置，使用店主已授权的发货时间表达，不声称订单已发货。',
    productStock:{...result.productStock,dispatchRuleVerified:true,dispatchDateVerified:false},merchantDispatchPolicy:proof,
    sources:[...(result.sources||[]),{id:'merchant-dispatch-policy:'+accountId+':v1',source:'merchant-approved-dispatch-policy',accountId,nativeProductId:pid,title:'店主已确认的发货回复规则',body:reply,approvedAt:policy.approvedAt,checkedAt:source.fetchedAt}]};
}
