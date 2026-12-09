import {createHash,randomUUID} from 'node:crypto';
import {AppError} from './assistant.mjs';
import {projectAftersalePlatformEvidence} from './wechat/aftersale-platform-evidence.mjs';
import {safeAftersaleTicketUrl} from './wechat/aftersale-media-download.mjs';

const id=value=>typeof value==='string'&&/^\d{1,32}$/.test(value)?value:Number.isSafeInteger(value)&&value>=0?String(value):null;
const fail=(message,status=400)=>{const error=new AppError(message,status);if(status===401||status===403){error.isAccessError=true;error.code=status===401?'AUTH_REQUIRED':'ACCESS_FORBIDDEN';}throw error;};

// Ticket URLs never leave the backend. An opaque reference is tied to the
// exact case snapshot, then buyer/order ownership is checked again on playback.
export function createAftersalePlatformMedia({platformCall,validateCase,assertCurrent,downloader,clock=()=>Date.now(),referenceLifetimeMs=120000,maxReferences=2000,mediaCacheLifetimeMs=60000,maxCachedMediaBytes=32*1024*1024,maxCachedMediaEntries=24}){
  if(!Number.isSafeInteger(mediaCacheLifetimeMs)||mediaCacheLifetimeMs<1||mediaCacheLifetimeMs>120000||!Number.isSafeInteger(maxCachedMediaBytes)||maxCachedMediaBytes<1||maxCachedMediaBytes>64*1024*1024||!Number.isSafeInteger(maxCachedMediaEntries)||maxCachedMediaEntries<1||maxCachedMediaEntries>64)throw new Error('Invalid aftersale media cache limits');
  const references=new Map(),jobs=new Set(),mediaCache=new Map(),mediaPending=new Map(),complaintPending=new Map();let closed=false,cachedBytes=0;
  const dropMedia=key=>{const item=mediaCache.get(key);if(item){cachedBytes-=item.value.bytes.length;mediaCache.delete(key);}};
  function pruneMedia(){
    for(const [key,value]of mediaCache)if(value.until<=clock())dropMedia(key);
    while(mediaCache.size>maxCachedMediaEntries||cachedBytes>maxCachedMediaBytes)dropMedia(mediaCache.keys().next().value);
  }
  const cacheSweep=setInterval(pruneMedia,Math.min(30000,mediaCacheLifetimeMs));cacheSweep.unref?.();
  const scopeKey=(cid,value,actor)=>[cid,actor?.id||'',value.accountId,value.openId,value.orderId,value.aftersaleId];
  async function complaintFor(cid,verified,actor,complaintId){
    assertCurrent(cid,actor,verified);
    const key=JSON.stringify([...scopeKey(cid,verified,actor),complaintId]);let pending=complaintPending.get(key);
    if(!pending){
      pending=Promise.resolve().then(()=>platformCall(verified.accountId,'aftersale/getcomplaintorder',{complaint_id:complaintId})).finally(()=>{if(complaintPending.get(key)===pending)complaintPending.delete(key);});
      if(complaintPending.size<100)complaintPending.set(key,pending);
    }
    const response=await pending;assertCurrent(cid,actor,verified);
    if(id(response?.after_sale_order_id)!==verified.aftersaleId||id(response?.order_id)!==verified.orderId)fail('协商记录与当前订单或售后单不一致，已停止读取。',409);
    return response;
  }
  function prune(){
    for(const [key,value] of references)if(value.until<=clock())references.delete(key);
    while(references.size>=maxReferences)references.delete(references.keys().next().value);
  }
  async function readVerified(cid,verified,actor){
    if(closed)fail('凭证服务正在重启，请稍后刷新。',503);
    assertCurrent(cid,actor,verified);
    const warnings=[];let complaint=null,complaintState='not-applicable';
    const rawComplaintId=verified.afterSale.complaint_id;
    if(rawComplaintId!==undefined&&rawComplaintId!==null&&rawComplaintId!==''){
      const complaintId=id(rawComplaintId);
      if(!complaintId){complaintState='unavailable';warnings.push('平台纠纷单编号未能核实，协商记录暂未读取。');}
      else{
        try{
          const response=await complaintFor(cid,verified,actor,complaintId);
          complaint=response;complaintState='available';
        }catch(error){
          assertCurrent(cid,actor,verified);
          if(error?.isAccessError||[401,403].includes(error?.status))throw error;
          complaintState='unavailable';warnings.push('微信协商记录本次未能读取；不代表没有协商材料，请刷新重试。');
        }
      }
    }
    const projected=projectAftersalePlatformEvidence(verified.afterSale,complaint);
    assertCurrent(cid,actor,verified);if(closed)fail('凭证服务正在重启，请稍后刷新。',503);
    const mapping=new Map(),items=[];let unavailableLinks=0;
    for(const item of projected.items){
      prune();const evidenceId=randomUUID(),safeUrl=safeAftersaleTicketUrl(item.ticketUrl);
      const mediaRevision=createHash('sha256').update(JSON.stringify([...scopeKey(cid,verified,actor),item.locator,item.kind,safeUrl])).digest('hex');
      const visible={id:evidenceId,mediaRevision,kind:item.kind,source:item.source,label:item.label,createdAt:item.createdAt,durationSeconds:item.durationSeconds,description:item.description,previewAvailable:!!safeUrl};
      mapping.set(item.locator,evidenceId);
      if(safeUrl)references.set(evidenceId,{cid,accountId:verified.accountId,openId:verified.openId,orderId:verified.orderId,aftersaleId:verified.aftersaleId,url:safeUrl,kind:item.kind,locator:item.locator,complaintId:id(rawComplaintId),until:clock()+referenceLifetimeMs});
      else{visible.previewError='该平台凭证的临时访问地址暂不支持在本系统读取。';unavailableLinks++;}
      items.push(visible);
    }
    const records=projected.records.map(({evidenceLocators,...record})=>({...record,evidenceIds:evidenceLocators.map(locator=>mapping.get(locator)).filter(Boolean)}));
    const allWarnings=[...warnings,...projected.warnings,...(unavailableLinks?['部分平台凭证的临时访问地址暂不支持读取，尚未完成预览。']:[])];
    return {items,records,previewAvailable:items.some(item=>item.previewAvailable),complaintState,
      state:allWarnings.length?'partial':items.length?'available':projected.hasMediaFields?'empty':'not-returned',warnings:allWarnings};
  }
  async function read(cid,evidenceId,actor){
    if(closed)fail('凭证服务正在重启，请稍后重试。',503);
    const reference=typeof evidenceId==='string'?references.get(evidenceId):null;
    if(!reference||reference.cid!==cid)fail('平台凭证引用已失效，请刷新售后详情后重新加载。',410);
    if(reference.until<=clock()){references.delete(evidenceId);fail('平台凭证链接需要更新，请刷新售后详情后重新加载。',410);}
    assertCurrent(cid,actor,reference);
    const task=(async()=>{
      const fresh=await validateCase(cid,{aftersaleId:reference.aftersaleId,orderId:reference.orderId},actor);
      if(fresh.accountId!==reference.accountId||fresh.openId!==reference.openId)fail('会话买家或店铺已变化，请重新打开售后详情。',409);
      assertCurrent(cid,actor,reference);
      if(closed||reference.until<=clock())fail('平台凭证链接需要更新，请刷新售后详情后重新加载。',410);
      let complaint=null;
      if(reference.locator.startsWith('history:')){
        const complaintId=id(fresh.afterSale?.complaint_id);
        if(!complaintId||complaintId!==reference.complaintId)fail('协商凭证已更新，请刷新售后详情后重新加载。',410);
        complaint=await complaintFor(cid,fresh,actor,complaintId);
      }
      const currentItem=projectAftersalePlatformEvidence(fresh.afterSale,complaint).items.find(item=>item.locator===reference.locator&&item.kind===reference.kind&&safeAftersaleTicketUrl(item.ticketUrl)===reference.url);
      if(!currentItem)fail('这份平台凭证已更新，请刷新售后详情后重新加载。',410);
      pruneMedia();const key=JSON.stringify([...scopeKey(cid,reference,actor),reference.kind,reference.url]);
      let result=mediaCache.get(key)?.value;
      if(!result){
        let pending=mediaPending.get(key);
        if(!pending){
          pending=Promise.resolve().then(()=>downloader.download(reference.url,reference.kind)).then(value=>{
            assertCurrent(cid,actor,reference);
            if(closed||reference.until<=clock())fail('平台凭证链接需要更新，请刷新售后详情后重新加载。',410);
            if(Buffer.isBuffer(value?.bytes)&&value.bytes.length>0&&value.bytes.length<=maxCachedMediaBytes){
              dropMedia(key);mediaCache.set(key,{value,until:Math.min(reference.until,clock()+mediaCacheLifetimeMs)});cachedBytes+=value.bytes.length;pruneMedia();
            }
            return value;
          }).finally(()=>{if(mediaPending.get(key)===pending)mediaPending.delete(key);});
          if(mediaPending.size<100)mediaPending.set(key,pending);
        }
        result=await pending;
      }
      assertCurrent(cid,actor,reference);
      if(closed)fail('凭证服务正在重启，请稍后重试。',503);
      if(reference.until<=clock())fail('平台凭证链接需要更新，请刷新售后详情后重新加载。',410);
      return {...result,kind:reference.kind};
    })();
    jobs.add(task);try{return await task;}finally{jobs.delete(task);}
  }
  return {readVerified,read,async close(){closed=true;clearInterval(cacheSweep);references.clear();mediaCache.clear();cachedBytes=0;await Promise.allSettled([...jobs]);mediaCache.clear();mediaPending.clear();complaintPending.clear();}};
}
