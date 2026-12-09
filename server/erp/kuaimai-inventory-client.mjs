import {KUAIMAI_EMPLOYEE_GATEWAY,normalizeKuaimaiErpUrl,validKuaimaiEmployeeToken} from './kuaimai-employee-client.mjs';

const messages={KUAIMAI_AUTH_EXPIRED:'快麦员工授权无效或已过期，请重新生成 Token。',KUAIMAI_WRONG_ENVIRONMENT:'Token 所属环境与所选快麦 ERP 环境不一致，请核对地址。',KUAIMAI_PERMISSION:'当前快麦员工授权没有库存查询权限。',KUAIMAI_UNAVAILABLE:'快麦库存查询暂时不可用，请稍后重试。',KUAIMAI_PROTOCOL:'快麦未返回可确认的库存查询结果。'};
export class KuaimaiInventoryError extends Error{
  constructor(code='KUAIMAI_PROTOCOL',status=502){super(messages[code]||messages.KUAIMAI_PROTOCOL);this.name='KuaimaiInventoryError';this.code=Object.hasOwn(messages,code)?code:'KUAIMAI_PROTOCOL';this.status=status;}
}
const fail=(code='KUAIMAI_PROTOCOL',status=502)=>new KuaimaiInventoryError(code,status);
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const identifier=value=>typeof value==='string'&&/^[1-9]\d{0,31}$/u.test(value)?value:Number.isSafeInteger(value)&&value>0?String(value):null;
const label=value=>typeof value==='string'&&value.trim()&&value.length<=200&&!/[\x00-\x1f\x7f]/u.test(value)?value.trim():null;
const integer=value=>typeof value==='number'&&Number.isSafeInteger(value)?value:typeof value==='string'&&/^-?(?:0|[1-9]\d*)$/u.test(value)&&Number.isSafeInteger(Number(value))?Number(value):null;
const PAGE_SIZE=200;
const QUANTITY_SOURCE='stock.alarm.queryListV2.detail4TotalStockList';
const QUANTITY_PATHS=['detail4TotalStockList[].availableNum','detail4TotalStockList[].totalNum','detail4TotalStockList[].lockNum'];
const READ_PATHS=new Set(['/print/warehouse/list','/item/stock/queryList','/stock/alarm/queryListV2']);
const merchantCode=value=>typeof value==='string'&&value&&value===value.trim()&&value.length<=200&&!/[,\x00-\x1f\x7f]/u.test(value)?value:null;
const unknownStock=item=>({merchantCode:item.merchantCode,sysItemId:item.sysItemId,sysSkuId:item.sysSkuId,availableStock:null,totalStock:null,lockedStock:null,purchaseInTransit:null,presaleStock:null,virtualStock:null});
function safeProjection(value,token){
  for(const entry of Object.values(value))if(entry!==null&&(typeof entry==='string'||typeof entry==='number')&&String(entry).includes(token))throw fail();
  return value;
}
function parse(raw,requireSuccess=false){
  let body;
  try{body=JSON.parse(raw,(key,value,context)=>{
    if(typeof value==='number'&&!Number.isFinite(value))throw Error();
    if(typeof value==='number'&&Number.isInteger(value)&&!Number.isSafeInteger(value)){if(/^-?\d+$/u.test(context?.source||''))return context.source;throw Error();}
    return value;
  });}catch{throw fail();}
  if(!object(body))throw fail();
  if(body.result===901||body.result==='901')throw fail('KUAIMAI_AUTH_EXPIRED',401);
  if(body.result===903||body.result==='903')throw fail('KUAIMAI_WRONG_ENVIRONMENT',409);
  if(body.result!==1&&body.result!=='1'||Object.hasOwn(body,'suc')&&body.suc!==true||requireSuccess&&body.suc!==true)throw fail();
  return body.data;
}
function abortable(value,signal){
  if(signal.aborted)return Promise.reject(fail('KUAIMAI_UNAVAILABLE',503));
  return new Promise((resolve,reject)=>{const abort=()=>reject(fail('KUAIMAI_UNAVAILABLE',503));signal.addEventListener('abort',abort,{once:true});Promise.resolve(value).then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));});
}
function discard(body){try{Promise.resolve(body?.cancel?.()).catch(()=>{});}catch{}}
function isTruncated(page,rowCount){
  if(rowCount>=PAGE_SIZE||page.hasNext===true||page.hasNext===1||page.hasNext==='1'||page.hasNext==='true')return true;
  const total=integer(page.total);if(total!==null&&total>rowCount)return true;
  if(object(page.page)){
    const pages=integer(page.page.totalPages??page.page.pages??page.page.pageCount);
    if(pages!==null&&pages>1)return true;
  }
  return false;
}

// Primary schemas: https://open-cli.kuaimai.com/registry/apis/
// item.stock.queryList.Y1444-174815, stock.alarm.queryListV2.Y1444-174819
// and print.warehouse.list.Y1650-169947. queryList locates SKU IDs only:
// its top-level visible-column counts are not confirmed warehouse quantities.
// Only exact warehouse/SKU total-stock detail establishes book stock here.
export function createKuaimaiInventoryClient({fetchImpl=fetch,clock=()=>Date.now(),timeoutMs=15000,maxResponseBytes=2*1024*1024}={}){
  if(typeof fetchImpl!=='function'||typeof clock!=='function'||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>120000||!Number.isInteger(maxResponseBytes)||maxResponseBytes<1||maxResponseBytes>4*1024*1024)throw new TypeError('Invalid Kuaimai inventory client configuration');
  async function query({accessToken,erpUrl,companyId,signal},path,queryParams){
    const targetHost=normalizeKuaimaiErpUrl(erpUrl),boundCompanyId=identifier(companyId);
    if(!READ_PATHS.has(path)||!validKuaimaiEmployeeToken(accessToken)||!boundCompanyId||boundCompanyId.includes(accessToken)||signal&&!(signal instanceof AbortSignal))throw fail('KUAIMAI_PROTOCOL',400);
    const controller=new AbortController(),abort=()=>controller.abort();let reader;
    const timer=setTimeout(abort,timeoutMs);signal?.addEventListener('abort',abort,{once:true});
    try{
      if(signal?.aborted)throw fail('KUAIMAI_UNAVAILABLE',503);
      const response=await abortable(fetchImpl(KUAIMAI_EMPLOYEE_GATEWAY,{method:'POST',headers:{Accept:'application/json','Content-Type':'application/json',accessToken},body:JSON.stringify({targetHost,method:'GET',path,queryParams,companyId:boundCompanyId}),credentials:'omit',redirect:'error',signal:controller.signal}),controller.signal);
      if(!response?.ok){discard(response?.body);throw response?.status===401?fail('KUAIMAI_AUTH_EXPIRED',401):response?.status===403?fail('KUAIMAI_PERMISSION',403):response?.status===429||response?.status>=500?fail('KUAIMAI_UNAVAILABLE',503):fail();}
      if(response.redirected||response.url&&response.url!==KUAIMAI_EMPLOYEE_GATEWAY){discard(response.body);throw fail();}
      const length=response.headers?.get?.('content-length');
      if(length&&(!/^\d+$/u.test(length)||Number(length)>maxResponseBytes)||!response.body?.getReader){discard(response.body);throw fail();}
      reader=response.body.getReader();const chunks=[];let size=0;
      while(true){const chunk=await abortable(reader.read(),controller.signal);if(chunk.done)break;size+=chunk.value.byteLength;if(size>maxResponseBytes)throw fail();chunks.push(Buffer.from(chunk.value));}
      let raw;try{raw=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));}catch{throw fail();}
      const data=parse(raw,path==='/stock/alarm/queryListV2');
      if(object(data)&&data.companyId!=null&&identifier(data.companyId)!==boundCompanyId)throw fail();
      return data;
    }catch(error){if(error instanceof KuaimaiInventoryError)throw error;throw fail('KUAIMAI_UNAVAILABLE',503);}
    finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);if(reader){discard(reader);try{reader.releaseLock();}catch{}}}
  }
  return {
    async readWarehouses(input={}){
      const boundCompanyId=identifier(input.companyId),data=await query(input,'/print/warehouse/list',{pageNo:'1',pageSize:String(PAGE_SIZE)});
      const page=Array.isArray(data)?data.length===0?{list:[]}:data.length===1?data[0]:null:data;
      if(!object(page)||!Array.isArray(page.list)||isTruncated(page,page.list.length))throw fail();
      const warehouses=[],seen=new Set();
      for(const row of page.list){
        if(!object(row))throw fail();
        const item={id:identifier(row.id),name:label(row.name),status:row.status==null?null:integer(row.status),type:row.type==null?null:integer(row.type),companyId:identifier(row.companyId)};
        if(!item.id||!item.name||item.companyId!==boundCompanyId||row.status!=null&&![0,1,2].includes(item.status)||row.type!=null&&![0,1,2].includes(item.type)||seen.has(item.id))throw fail();
        seen.add(item.id);warehouses.push(safeProjection(item,input.accessToken));
      }
      return warehouses;
    },
    async readInventory(input={}){
      const warehouseId=identifier(input.warehouseId),codes=input.merchantCodes;
      if(!warehouseId||!Array.isArray(codes)||codes.length<1||codes.length>50||codes.some(code=>!merchantCode(code)||validKuaimaiEmployeeToken(input.accessToken)&&code.includes(input.accessToken)))throw fail('KUAIMAI_PROTOCOL',400);
      const requested=[...new Set(codes)],data=await query(input,'/item/stock/queryList',{pageNo:'1',pageSize:String(PAGE_SIZE),skuOuterId:requested.join(','),warehouseIds:warehouseId,pageType:'ITEM_STOCK'});
      if(!object(data)||!Array.isArray(data.list)||data.list.length>PAGE_SIZE)throw fail();
      let complete=!isTruncated(data,data.list.length);const wanted=new Set(requested),items=new Map(),uncertain=new Set();
      for(const row of data.list){
        if(!object(row)){complete=false;continue;}
        const code=row.skuOuterId;
        if(typeof code!=='string'||!wanted.has(code)){complete=false;continue;}
        const sysItemId=identifier(row.sysItemId),sysSkuId=identifier(row.sysSkuId);
        const rowWarehouses=[row.wareHouseId,row.warehouseId].filter(value=>value!=null),rowCompany=row.companyId;
        if(!sysItemId||!sysSkuId||rowWarehouses.some(value=>identifier(value)!==warehouseId)||rowCompany!=null&&identifier(rowCompany)!==identifier(input.companyId)){
          uncertain.add(code);items.delete(code);complete=false;continue;
        }
        const item={merchantCode:code,sysItemId,sysSkuId,parentCode:merchantCode(row.outerId)};
        if(!item.parentCode)complete=false;
        safeProjection(item,input.accessToken);
        if(uncertain.has(code))continue;
        const previous=items.get(code);
        if(previous&&JSON.stringify(previous)!==JSON.stringify(item)){uncertain.add(code);items.delete(code);complete=false;continue;}
        items.set(code,item);
      }
      if(items.size!==requested.length)complete=false;
      const identities=new Map();
      for(const [code,item]of items){const key=item.sysItemId+':'+item.sysSkuId;if(identities.has(key)){uncertain.add(code);uncertain.add(identities.get(key));complete=false;}else identities.set(key,code);}
      for(const code of uncertain)items.delete(code);
      const normalized=new Map([...items].map(([code,item])=>[code,unknownStock(item)]));
      if(complete){
        let detailData;
        try{detailData=await query(input,'/stock/alarm/queryListV2',{warehouseId,outerIds:[...new Set([...items.values()].map(item=>item.parentCode))].join(','),pageNo:'1',pageSize:String(PAGE_SIZE)});}catch{complete=false;}
        if(complete&&(!object(detailData)||!Array.isArray(detailData.list)||detailData.list.length>PAGE_SIZE||isTruncated(detailData,detailData.list.length)))complete=false;
        if(complete){
          const proofs=new Map(),conflicts=new Set();
          for(const row of detailData.list){
            if(!object(row)){complete=false;break;}
            const itemId=identifier(row.sysItemId),skuId=identifier(row.sysSkuId),key=itemId&&skuId?itemId+':'+skuId:null;
            if(!key){complete=false;break;}
            const code=identities.get(key);if(!code||!items.has(code))continue;
            const item=items.get(code);
            if(row.companyId!=null&&identifier(row.companyId)!==identifier(input.companyId)
              ||row.skuOuterId!=null&&row.skuOuterId!==code
              ||row.mainOuterId!=null&&row.mainOuterId!==item.parentCode
              ||row.outerId!=null&&row.outerId!==item.parentCode&&row.outerId!==code
              ||!Array.isArray(row.detail4TotalStockList)||row.detail4TotalStockList.length>PAGE_SIZE){conflicts.add(key);continue;}
            const malformed=row.detail4TotalStockList.some(detail=>!object(detail)||!identifier(detail.warehouseId)||!identifier(detail.sysItemId)||!identifier(detail.sysSkuId)
              ||identifier(detail.warehouseId)===warehouseId&&(identifier(detail.sysItemId)!==itemId||identifier(detail.sysSkuId)!==skuId));
            if(malformed){conflicts.add(key);continue;}
            const details=row.detail4TotalStockList.filter(detail=>object(detail)&&identifier(detail.sysItemId)===itemId&&identifier(detail.sysSkuId)===skuId&&identifier(detail.warehouseId)===warehouseId);
            if(details.length!==1||details[0].companyId!=null&&identifier(details[0].companyId)!==identifier(input.companyId)||proofs.has(key)){conflicts.add(key);continue;}
            const detail=details[0],proof={availableStock:integer(detail.availableNum),totalStock:integer(detail.totalNum),lockedStock:integer(detail.lockNum)};
            if(Object.values(proof).some(value=>value===null)){conflicts.add(key);continue;}
            safeProjection(proof,input.accessToken);proofs.set(key,proof);
          }
          if(complete){
            for(const [code,item]of items){const key=item.sysItemId+':'+item.sysSkuId,proof=proofs.get(key);if(!proof||conflicts.has(key)){complete=false;continue;}Object.assign(normalized.get(code),proof);}
          }
        }
      }
      let checkedAt;try{checkedAt=new Date(clock()).toISOString();}catch{throw fail();}
      return {checkedAt,warehouseId,items:requested.flatMap(code=>normalized.has(code)?[normalized.get(code)]:[]),complete,quantitySource:QUANTITY_SOURCE,quantitySourcePaths:[...QUANTITY_PATHS]};
    },
  };
}
