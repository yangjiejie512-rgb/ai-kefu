const text=(value,maximum=1000)=>typeof value==='string'?value.trim().slice(0,maximum):'';
const quantity=value=>Number.isSafeInteger(value)?value:null;
const labels={'in-stock':'现货','oversold':'超卖','out-of-stock':'暂无现货','mixed':'分规格查看','unverified':'库存未核实'};
const knownStatus=(value,summary=false)=>Object.hasOwn(labels,text(value?.code))&&(summary||value.code!=='mixed')?text(value.code):'unverified';

export function productStockView(value,{accountId,productId}={}){
  if(!value||value.accountId!==accountId||value.productId!==productId||typeof value.checkedAt!=='string'||value.checkedAt.length>64||!Number.isFinite(Date.parse(value.checkedAt))||
    !Array.isArray(value.rows)||value.rows.length>2000)throw Error('仓库状态与当前店铺或商品不一致，请重新读取。');
  const warehouse=value.warehouse&&text(value.warehouse.id)&&text(value.warehouse.name)?{id:text(value.warehouse.id),name:text(value.warehouse.name,160)}:null;
  const usable=!!warehouse&&value.status==='verified',summaryCode=usable?knownStatus(value.summary,true):'unverified';
  const rows=value.rows.map((row,index)=>{
    const code=usable?knownStatus(row?.status):'unverified',sales=row?.salesType,verified=code!=='unverified';
    return {key:text(row?.skuId)||String(index),color:text(row?.color,512)||'未标明颜色',size:text(row?.size,512)||'未标明尺码',label:text(row?.label,1200),
      merchantCode:text(row?.merchantCode),availableStock:verified?quantity(row?.availableStock):null,lockedStock:verified?quantity(row?.lockedStock):null,totalStock:verified?quantity(row?.totalStock):null,
      status:{code,label:labels[code]},salesType:sales&&text(sales.code)&&text(sales.label)?{code:text(sales.code),label:text(sales.label),source:text(sales.source)}:null};
  });
  const complete=usable&&value.complete===true&&rows.length>0&&rows.every(row=>row.status.code!=='unverified');
  const code=complete?summaryCode:'unverified',partial=usable&&!complete&&rows.some(row=>row.status.code!=='unverified');
  return {accountId,productId,checkedAt:value.checkedAt,warehouse,complete,status:text(value.status),
    summary:{code,label:partial?'部分规格资料未完整核实':labels[code]},rows,warnings:Array.isArray(value.warnings)?value.warnings.filter(item=>typeof item==='string'&&item.trim()).slice(0,20).map(item=>text(item)):[]};
}

/** Each response belongs to one account/product and one read generation.
 * A refresh clears previous stock immediately; a failed read never leaves
 * old numbers displayed as the current warehouse result. */
export function createProductStockReader({api,onChange=()=>{}}){
  let scope=null,generation=0,pending=null,disposed=false;
  let current={phase:'idle',data:null,error:''};
  const emit=value=>{current=value;if(!disposed)onChange(value);};
  return {
    setScope(next){
      generation++;scope=next&&typeof next.accountId==='string'&&next.accountId&&/^\d{1,32}$/.test(next.productId||'')?{accountId:next.accountId,productId:next.productId}:null;
      pending=null;emit({phase:'idle',data:null,error:''});
    },
    snapshot(){return current;},
    read(){
      if(disposed||!scope)return Promise.resolve(current);
      if(pending)return pending;
      const selected={...scope},stamp=++generation;
      emit({phase:'loading',data:null,error:''});
      const request=Promise.resolve().then(()=>api('/wechat/'+encodeURIComponent(selected.accountId)+'/product-stock-status/'+encodeURIComponent(selected.productId),'GET',undefined,{timeoutMs:45000})).then(value=>{
        const data=productStockView(value,selected);
        if(!disposed&&stamp===generation)emit({phase:'ready',data,error:''});
        return current;
      }).catch(error=>{
        if(!disposed&&stamp===generation)emit({phase:'error',data:null,error:error?.message||'仓库状态暂时无法读取，请刷新重试。'});
        return current;
      }).finally(()=>{if(pending===request)pending=null;});
      pending=request;return request;
    },
    dispose(){disposed=true;generation++;scope=null;pending=null;current={phase:'idle',data:null,error:''};},
  };
}
