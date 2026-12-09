export const AFTERSALE_EVIDENCE_MAX_BYTES=30*1024*1024;
export const AFTERSALE_PLATFORM_VIDEO_MAX_BYTES=100*1024*1024;
const imageTypes=new Set(['image/jpeg','image/png','image/webp','image/gif']);
const platformVideoTypes=new Set(['video/mp4','video/webm','video/quicktime']);
const numericId=value=>typeof value==='string'&&/^\d{1,32}$/u.test(value)?value:'';
const evidenceId=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,128}$/u.test(value);
const platformRecordId=value=>typeof value==='string'&&/^[A-Za-z0-9_:-]{1,128}$/u.test(value);
const platformEvidenceId=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu.test(value);
const mediaRevision=value=>typeof value==='string'&&/^[a-f0-9]{64}$/u.test(value);
export const aftersaleEvidenceMediaIdentity=(item,platform=false)=>platform&&mediaRevision(item?.mediaRevision)?item.mediaRevision:item?.id;
const clean=value=>typeof value==='string'?value.trim():'';

export function aftersaleDetailScope({conversation,actor,aftersaleId,orderId}={}){
  return JSON.stringify([conversation?.id||'',conversation?.account_id||'',actor?.id||'',numericId(aftersaleId),numericId(orderId)]);
}

export function checkedAftersaleDetail(value,{aftersaleId,orderId}={}){
  if(!value||typeof value!=='object'||Array.isArray(value)||!numericId(aftersaleId)||value.id!==aftersaleId||!numericId(value.orderId)||orderId&&value.orderId!==orderId)throw new Error('未返回当前订单和售后单的对应详情，请重新读取。');
  return value;
}

export function localAftersaleEvidence(items){
  return (Array.isArray(items)?items:[]).filter(row=>row&&row.local===true&&row.source==='merchant'&&evidenceId(row.id)&&['image','video'].includes(row.kind));
}

export function evidenceProvenance(row){
  if(row?.local===true&&row.source==='merchant')return row.purpose==='unpacking'?'商家上传 · 拆包凭证':'商家上传凭证';
  if(row?.platform===true)return row.source==='buyer'?'微信平台 · 买家凭证':row.source==='merchant'?'微信平台 · 商家凭证':'微信平台凭证 · 上传方未注明';
  return '平台未注明来源的凭证';
}

export function platformAftersaleEvidence(items){
  const seen=new Set();
  return (Array.isArray(items)?items:[]).flatMap(row=>{
    if(!row||!platformEvidenceId(row.id)||!['image','video'].includes(row.kind)||row.local===true||seen.has(row.id))return [];
    seen.add(row.id);
    return [{id:row.id,...(mediaRevision(row.mediaRevision)?{mediaRevision:row.mediaRevision}:{}),kind:row.kind,platform:true,source:['buyer','merchant'].includes(row.source)?row.source:'platform',label:clean(row.label)||(row.kind==='video'?'平台视频凭证':'平台图片凭证'),createdAt:clean(row.createdAt)||null,durationSeconds:typeof row.durationSeconds==='number'&&Number.isFinite(row.durationSeconds)&&row.durationSeconds>=0?row.durationSeconds:null,description:clean(row.description),previewAvailable:row.previewAvailable===true,previewError:clean(row.previewError)}];
  });
}

export function platformAftersaleRecords(records,items){
  const known=new Set(items.map(item=>item.id)),seen=new Set();
  return (Array.isArray(records)?records:[]).flatMap(row=>{
    if(!row||!platformRecordId(row.id)||seen.has(row.id))return [];
    seen.add(row.id);
    const evidenceIds=[...new Set((Array.isArray(row.evidenceIds)?row.evidenceIds:[]).filter(value=>platformEvidenceId(value)&&known.has(value)))];
    const content=clean(row.content);
    return content||evidenceIds.length?[{id:row.id,createdAt:clean(row.createdAt)||null,content,source:['buyer','merchant'].includes(row.source)?row.source:'platform',evidenceIds}]:[];
  });
}

export function platformEvidenceStateMessage(state,{itemCount=0,recordCount=0}={}){
  if(state==='partial')return '平台本次仅返回部分凭证或协商记录；未显示的内容请刷新详情或到微信小店后台核对。';
  if(state==='not-returned')return '平台本次未提供完整的凭证与协商记录，不能据此判断是否已经上传。';
  if(state==='empty'&&!itemCount&&!recordCount)return '平台本次返回的凭证与协商记录为空。';
  if(itemCount)return '图片可直接查看，视频请点击“加载视频”后播放；链接失效时请刷新详情。';
  if(recordCount)return '平台本次返回了协商记录，未返回可识别的图片或视频。';
  return '平台本次未返回可识别的凭证与协商记录，请刷新详情或到微信小店后台核对。';
}

export function returnLogisticsItems(items){
  return (Array.isArray(items)?items:[]).flatMap(row=>{
    if(!row||typeof row!=='object'||Array.isArray(row))return [];
    const company=clean(row.company),carrierId=clean(row.carrierId),waybillId=clean(row.waybillId);
    const events=(Array.isArray(row.events)?row.events:[]).flatMap(event=>{
      const description=clean(event?.description);if(!description)return [];
      return [{time:clean(event.time)||null,description,status:clean(event.status)}];
    }).map((event,index)=>({event,index,time:Date.parse(event.time)})).sort((a,b)=>Number.isFinite(a.time)&&Number.isFinite(b.time)?a.time-b.time||a.index-b.index:Number.isFinite(a.time)?-1:Number.isFinite(b.time)?1:a.index-b.index).map(row=>row.event);
    const latest=clean(row.latest?.description)?{time:clean(row.latest.time)||null,description:clean(row.latest.description)}:null;
    if(!company&&!carrierId&&!waybillId&&!events.length&&!latest)return [];
    return [{company,carrierId,waybillId,state:clean(row.state),statusText:clean(row.statusText),latest,events,checkedAt:clean(row.checkedAt)||null,warning:clean(row.warning)}];
  });
}

export function checkedReturnLogistics(value,{aftersaleId,orderId}={}){
  if(!value||typeof value!=='object'||Array.isArray(value)||!numericId(aftersaleId)||!numericId(orderId)||value.aftersaleId!==aftersaleId||value.orderId!==orderId||!Array.isArray(value.items))throw new Error('未返回当前售后单和订单对应的退货物流，请重新核对。');
  return {items:returnLogisticsItems(value.items),state:clean(value.state),checkedAt:clean(value.checkedAt)||null,warnings:(Array.isArray(value.warnings)?value.warnings:[]).map(clean).filter(Boolean)};
}

export function returnLogisticsStateMessage(state,itemCount=0){
  if(state==='deferred')return '正在后台读取退货物流轨迹；已返回的退货运单信息先显示，不影响查看售后说明和凭证。';
  if(state==='failed')return '退货物流轨迹暂时读取失败，已显示的运单信息仍保留。';
  if(state==='partial')return '本次仅取得部分退货物流信息，请结合已返回的运单与轨迹核对。';
  if(state==='not-returned')return itemCount?'平台本次未提供完整退货轨迹，已返回的运单信息显示如下。':'平台本次未提供退货运单或轨迹，不能据此判断是否已寄回。';
  return itemCount?'以下为买家寄回的退货物流，不代表商家发货物流。':'平台本次未返回买家寄回的退货运单。';
}

export function checkedPlatformMediaBlob(value,kind){
  if(!(value instanceof Blob)||!['image','video'].includes(kind)||!Number.isSafeInteger(value.size)||value.size<=0)throw new Error('平台凭证内容未能核实，请刷新详情后重试。');
  const mime=value.type.toLowerCase().split(';')[0].trim(),limit=kind==='video'?AFTERSALE_PLATFORM_VIDEO_MAX_BYTES:AFTERSALE_EVIDENCE_MAX_BYTES;
  if(!(kind==='video'?platformVideoTypes:imageTypes).has(mime))throw new Error('平台凭证格式暂不支持预览，请到微信小店后台查看原件。');
  if(value.size>limit)throw new Error('平台'+(kind==='video'?'视频超过100MB':'图片超过30MB')+'，请到微信小店后台查看原件。');
  return value;
}

// Each mounted preview owns its URL. Late responses cannot revive a disposed
// preview, and replacing or clearing one always releases its previous Blob.
export function createPlatformMediaLease(urlApi=URL){
  let src='',disposed=false;
  const clear=()=>{if(src){urlApi.revokeObjectURL(src);src='';}};
  return {replace(value,kind){if(disposed)return '';checkedPlatformMediaBlob(value,kind);clear();src=urlApi.createObjectURL(value);return src;},clear,dispose(){disposed=true;clear();}};
}

export function aftersaleUploadFile(file,expectedKind){
  const mimeType=typeof file?.type==='string'?file.type.toLowerCase():'';
  const kind=mimeType==='video/mp4'?'video':imageTypes.has(mimeType)?'image':'';
  if(!kind||expectedKind&&kind!==expectedKind)throw new Error('请上传 MP4 视频，或 JPG、PNG、WEBP、GIF 图片。');
  if(!Number.isSafeInteger(file.size)||file.size<=0||file.size>AFTERSALE_EVIDENCE_MAX_BYTES)throw new Error('单个凭证文件须大于0且不超过30MB。');
  if(typeof file.name!=='string'||!file.name.trim()||file.name.length>100)throw new Error('请使用100字以内的文件名后重新选择。');
  return {kind,mimeType,name:file.name.trim(),bytes:file.size};
}

export const aftersaleDetailMoney=value=>Number.isSafeInteger(value)&&value>=0?'¥'+(value/100).toFixed(2):'平台未提供';
export const aftersaleDetailCount=value=>Number.isSafeInteger(value)&&value>=0?String(value):'平台未提供';

export function aftersaleRemainingTime(value){
  if(!Number.isSafeInteger(value)||value<0)return '平台未提供';
  if(value===0)return '0秒';
  let remaining=value;
  return [['天',86400],['小时',3600],['分钟',60],['秒',1]].map(([unit,seconds])=>{const amount=Math.floor(remaining/seconds);remaining%=seconds;return amount?amount+unit:'';}).join('');
}
