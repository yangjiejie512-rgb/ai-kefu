import React,{useEffect,useRef,useState} from 'react';
import {AlertCircle,Copy,FileText,ImagePlus,LoaderCircle,RefreshCw,Truck,Upload,Video,X} from 'lucide-react';
import {ZoomableImage} from './BuyerMedia.jsx';
import {copyMessageText,mediaDataUrl} from './message-actions.mjs';
import {chatTimestamp} from './chat-timestamp.mjs';
import {aftersaleCaseTypeLabel,aftersaleCaseStatusLabel} from './aftersales-view.mjs';
import {AFTERSALE_EVIDENCE_MAX_BYTES,aftersaleDetailScope,checkedAftersaleDetail,localAftersaleEvidence,platformAftersaleEvidence,platformAftersaleRecords,platformEvidenceStateMessage,returnLogisticsItems,checkedReturnLogistics,returnLogisticsStateMessage,createPlatformMediaLease,aftersaleEvidenceMediaIdentity,evidenceProvenance,aftersaleUploadFile,aftersaleDetailMoney,aftersaleDetailCount,aftersaleRemainingTime} from './aftersale-detail-view.mjs';
import './aftersale-detail.css';

const rows=value=>Array.isArray(value)?value:[];
const text=value=>typeof value==='string'?value.trim():'';
const count=value=>Number.isSafeInteger(value)&&value>=0?value:null;
const when=value=>value?chatTimestamp(value).label:'平台未提供';
const actorName=value=>typeof value==='string'?value:text(value?.name)||text(value?.displayName);

function EvidenceMedia({api,cid,scope,item,transport='local'}){
  const [src,setSrc]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[attempt,setAttempt]=useState(0);
  const container=useRef(null),generation=useRef(0),loading=useRef(false),activeScope=useRef(scope),mediaLease=useRef(null);activeScope.current=scope;
  const platform=transport==='platform',previewable=!platform||item.previewAvailable===true;
  const mediaIdentity=aftersaleEvidenceMediaIdentity(item,platform),liveItem=useRef(null);liveItem.current={id:item.id,mediaIdentity,scope};
  useEffect(()=>{
    const stamp=++generation.current,lease=platform?createPlatformMediaLease():null;let active=true,observer;mediaLease.current=lease;loading.current=false;setSrc('');setError('');setBusy(false);
    const current=()=>active&&stamp===generation.current&&activeScope.current===scope&&liveItem.current?.mediaIdentity===mediaIdentity;
    async function load(){
      if(!previewable||loading.current||!current())return;loading.current=true;setBusy(true);setError('');observer?.disconnect();
      try{
        const value=await api('/conversations/'+encodeURIComponent(cid)+'/aftersales/'+(platform?'platform-media/':'evidence/')+encodeURIComponent(liveItem.current.id),'GET',undefined,platform?{timeoutMs:180000,responseFormat:'blob'}:{timeoutMs:300000});
        if(!current())return;
        if(platform)setSrc(lease.replace(value,item.kind));
        else{
          if(value?.kind!==item.kind||!Number.isSafeInteger(value.bytes)||value.bytes<=0||value.bytes>AFTERSALE_EVIDENCE_MAX_BYTES||item.kind==='video'&&value.mimeType!=='video/mp4'||item.kind==='image'&&!['image/jpeg','image/png','image/webp','image/gif'].includes(value.mimeType))throw new Error('凭证文件类型或大小未能核实，请重新加载。');
          setSrc(mediaDataUrl(value));
        }
      }catch(caught){if(current()){lease?.clear();setSrc('');setError(caught.message||'凭证暂时无法读取，请重试。');}}
      finally{if(current()){loading.current=false;setBusy(false);}}
    }
    if(previewable&&(item.kind==='image'||attempt>0)){
      if(item.kind==='image'&&attempt===0&&typeof IntersectionObserver==='function'&&container.current){observer=new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting))load();},{rootMargin:'80px'});observer.observe(container.current);}else load();
    }
    return()=>{active=false;generation.current++;loading.current=false;observer?.disconnect();lease?.dispose();if(mediaLease.current===lease)mediaLease.current=null;};
  },[api,cid,scope,mediaIdentity,item.kind,attempt,platform,previewable]);
  const name=text(item.label)||(item.kind==='video'?'商家视频凭证':'商家图片凭证');
  function mediaError(message){mediaLease.current?.clear();setSrc('');setError(message+(platform?' 请到微信小店后台核对原件。':''));}
  return <article ref={container} id={platform?'platform-evidence-'+item.id:undefined} className={'aftersale-evidence-card '+item.kind}>
    <div className="aftersale-evidence-preview">{src?item.kind==='image'?<ZoomableImage src={src} name={name} onError={()=>mediaError('图片暂时无法显示。')}/>:<video src={src} controls playsInline preload="metadata" aria-label={name} onError={()=>mediaError('当前浏览器暂时无法播放此视频。')}/>:<div className="aftersale-evidence-empty">{!previewable?<span>{text(item.previewError)||'平台提供的此凭证暂不支持在这里预览，请刷新详情或到微信小店后台查看原件。'}</span>:busy?<span role="status"><LoaderCircle size={15} className="spin"/>正在加载{item.kind==='video'?'视频':'图片'}…</span>:<button type="button" className="button" onClick={()=>setAttempt(value=>value+1)}>{item.kind==='video'?<Video size={15}/>:<ImagePlus size={15}/>} {error?'重新加载':item.kind==='video'?'加载视频':'加载图片'}</button>}</div>}</div>
    <strong>{name}</strong><small>{evidenceProvenance(item)}{!platform&&actorName(item.uploadedBy)?' · '+actorName(item.uploadedBy):''}</small>
    {item.createdAt&&<small>{platform?'平台记录时间：':'上传时间：'}{when(item.createdAt)}</small>}{platform&&item.kind==='video'&&item.durationSeconds!==null&&<small>平台标注时长：{item.durationSeconds}秒</small>}{text(item.description)&&<p>{item.description}</p>}
    {error&&<p role="alert" className="aftersale-detail-error">{error}{src&&<button type="button" className="button" onClick={()=>setAttempt(value=>value+1)}>重新加载</button>}</p>}
  </article>;
}

function ReturnLogistics({api,cid,scope:detailScope,aftersaleId,orderId,initialItems,initialState,initialWarnings,checkedAt}){
  const scope=JSON.stringify([detailScope,cid,aftersaleId,orderId]);
  const [view,setView]=useState(()=>({scope,items:returnLogisticsItems(initialItems),state:initialState||'',checkedAt,warnings:rows(initialWarnings).map(text).filter(Boolean)})),[busy,setBusy]=useState(false),[error,setError]=useState(''),[feedback,setFeedback]=useState('');
  const generation=useRef(0),scopeRef=useRef(scope),locked=useRef(false),copySerial=useRef(0);scopeRef.current=scope;
  const current=(stamp,key)=>stamp===generation.current&&key===scopeRef.current;
  useEffect(()=>{
    ++generation.current;copySerial.current++;locked.current=false;setBusy(false);setError('');setFeedback('');setView({scope,items:returnLogisticsItems(initialItems),state:initialState||'',checkedAt,warnings:rows(initialWarnings).map(text).filter(Boolean)});
    return()=>{generation.current++;copySerial.current++;locked.current=false;};
  },[scope,api,initialItems,initialState,initialWarnings,checkedAt]);
  async function refresh(){
    if(locked.current)return;const stamp=generation.current,key=scope;locked.current=true;setBusy(true);setError('');setFeedback('');
    try{
      const result=await api('/conversations/'+encodeURIComponent(cid)+'/aftersales/return-logistics','POST',{aftersaleId,orderId});
      if(!current(stamp,key))return;
      const next=checkedReturnLogistics(result,{aftersaleId,orderId});setView({scope:key,...next});
    }catch(caught){if(current(stamp,key))setError(caught.message||'退货物流暂时读取失败，已显示的运单信息仍保留。');}
    finally{if(current(stamp,key)){locked.current=false;setBusy(false);}}
  }
  useEffect(()=>{
    // The initial detail response already contains the known return waybill.
    // Read slower courier events independently so it cannot block case/media.
    if(initialState==='deferred')refresh();
  },[scope,api,initialState,initialItems]);
  async function copy(waybillId){
    const stamp=generation.current,key=scope,serial=++copySerial.current;
    try{await copyMessageText(waybillId);if(current(stamp,key)&&serial===copySerial.current)setFeedback('完整退货运单号已复制。');}
    catch(caught){if(current(stamp,key)&&serial===copySerial.current)setFeedback(caught.message||'复制未完成，请选中完整运单号后复制。');}
  }
  const shown=view.scope===scope?view:{items:[],state:'not-returned',warnings:[]};
  return <section className="aftersale-detail-block aftersale-return-logistics" aria-label="退货物流（买家寄回）"><div className="aftersale-return-heading"><h5><Truck size={16}/>退货物流（买家寄回）</h5><button type="button" className="button" disabled={busy} onClick={refresh}>{busy?<LoaderCircle size={14} className="spin"/>:<RefreshCw size={14}/>} {busy?'正在查询…':'刷新退货物流'}</button></div>
    <p className="aftersale-detail-muted">{returnLogisticsStateMessage(shown.state,shown.items.length)}只读取运单和轨迹，不修改售后处理状态。</p>
    {error&&<p role="alert" className="aftersale-detail-error">{error}</p>}{feedback&&<p role="status" className="aftersale-return-copy-status">{feedback}</p>}
    {shown.items.map((item,index)=><article key={item.waybillId+':'+index} className="aftersale-return-package"><dl className="aftersale-return-info"><div><dt>退货快递</dt><dd>{item.company||'快递公司未提供'}{item.carrierId&&<small>承运商编号：{item.carrierId}</small>}</dd></div><div><dt>完整退货运单号</dt><dd className="aftersale-return-waybill">{item.waybillId?<><code>{item.waybillId}</code><button type="button" className="button" aria-label="复制完整退货运单号" onClick={()=>copy(item.waybillId)}><Copy size={13}/>复制单号</button></>:'平台本次未提供运单号'}</dd></div></dl>
      {item.statusText&&<p className="aftersale-return-state">快递进展：{item.statusText}</p>}
      {item.latest&&<div className="aftersale-return-latest"><strong>最新退回进展</strong><p>{item.latest.description}</p>{item.latest.time&&<small>轨迹时间：{when(item.latest.time)}</small>}</div>}
      {item.events.length>0?<ol className="aftersale-return-events" aria-label="买家寄回物流轨迹（按时间顺序）">{item.events.map((event,eventIndex)=><li key={(event.time||'unknown')+':'+eventIndex}><time dateTime={event.time||undefined}>{when(event.time)}</time><p>{event.description}</p></li>)}</ol>:<p className="aftersale-detail-muted">{item.latest?'平台本次未返回逐条快递轨迹。':'暂未取得快递轨迹；单号已填写不代表快递已揽收或已签收。'}</p>}
      {item.warning&&<p className="aftersale-detail-warnings">{item.warning}</p>}{item.checkedAt&&<small className="aftersale-detail-muted">此运单读取时间：{when(item.checkedAt)}</small>}
    </article>)}
    {shown.warnings.length>0&&<ul className="aftersale-detail-warnings">{shown.warnings.map((warning,index)=><li key={index}>{warning}</li>)}</ul>}{shown.checkedAt&&<small className="aftersale-detail-muted">退货物流读取时间：{when(shown.checkedAt)}</small>}
  </section>;
}

function PlatformEvidence({platform,api,cid,scope}){
  const items=platformAftersaleEvidence(platform.items),records=platformAftersaleRecords(platform.records,items),warnings=rows(platform.warnings).map(text).filter(Boolean);
  const groups=[['buyer','买家凭证'],['merchant','商家凭证'],['platform','平台协商凭证（上传方未注明）']],images=items.filter(item=>item.kind==='image').length,videos=items.length-images;
  const buyerImages=count(platform.imageCount),merchantImages=count(platform.merchantImageCount),byId=new Map(items.map(item=>[item.id,item]));
  return <section className="aftersale-detail-block aftersale-platform-evidence" aria-label="微信售后凭证与协商记录"><h5>微信售后凭证与协商记录</h5>
    {items.length>0&&<p className="aftersale-platform-count">本次可识别凭证：{images}张图片 · {videos}段视频</p>}
    <p className="aftersale-detail-muted">{platformEvidenceStateMessage(platform.state,{itemCount:items.length,recordCount:records.length})}</p>
    {groups.map(([source,label])=>{const group=items.filter(item=>item.source===source);return group.length>0&&<section className="aftersale-platform-group" key={source}><h6>{label}</h6><div className="aftersale-evidence-grid">{group.map(item=><EvidenceMedia key={scope+':platform:'+aftersaleEvidenceMediaIdentity(item,true)} transport="platform" api={api} cid={cid} scope={scope} item={item}/>)}</div></section>;})}
    {!items.length&&(buyerImages!==null||merchantImages!==null)&&<p className="aftersale-detail-muted">平台另返回图片计数：买家{buyerImages===null?'数量未提供':buyerImages+'张'} · 商家{merchantImages===null?'数量未提供':merchantImages+'张'}。计数不代表可预览原件。</p>}
    {records.length>0&&<section className="aftersale-platform-records"><h6>平台协商记录</h6><ol>{records.map(record=><li key={record.id}>{record.createdAt&&<small>平台记录时间：{when(record.createdAt)}</small>}{record.content&&<p>{record.content}</p>}{record.evidenceIds.length>0&&<div className="aftersale-record-evidence">关联凭证：{record.evidenceIds.map(id=><a key={id} href={'#platform-evidence-'+id}>{byId.get(id).label}</a>)}</div>}</li>)}</ol></section>}
    {warnings.length>0&&<ul className="aftersale-detail-warnings">{warnings.map((warning,index)=><li key={index}>{warning}</li>)}</ul>}<a href="https://store.weixin.qq.com/shop/" target="_blank" rel="noopener noreferrer">打开微信小店后台</a>
  </section>;
}

export default function AftersaleDetail({api,conversation,actor,aftersaleId,orderId='',onClose,canUpload=false}){
  const cid=conversation?.id,scope=aftersaleDetailScope({conversation,actor,aftersaleId,orderId}),base='/conversations/'+encodeURIComponent(cid||'')+'/aftersales';
  const [view,setView]=useState({scope:'',details:null,busy:false,error:''});
  const [file,setFile]=useState(null),[description,setDescription]=useState(''),[uploading,setUploading]=useState(false),[uploadError,setUploadError]=useState(''),[notice,setNotice]=useState(''),[readingPercent,setReadingPercent]=useState(null);
  const generation=useRef(0),readSerial=useRef(0),scopeRef=useRef(scope),uploadLock=useRef(false),reader=useRef(null),permission=useRef(canUpload),videoInput=useRef(null),imageInput=useRef(null);
  scopeRef.current=scope;permission.current=canUpload;
  const current=(stamp,key)=>stamp===generation.current&&key===scopeRef.current;
  async function refreshDetails(stamp=generation.current,key=scope){
    if(!current(stamp,key))return;
    if(!cid||!aftersaleId){setView({scope:key,details:null,busy:false,error:'请先选择要查看的售后单。'});return;}
    const serial=++readSerial.current;setView(previous=>({scope:key,details:previous.scope===key?previous.details:null,busy:true,error:''}));
    try{
      const value=await api(base+'/details','POST',{aftersaleId,...(orderId?{orderId}:{}),includeReturnLogistics:false});
      if(current(stamp,key)&&serial===readSerial.current)setView({scope:key,details:checkedAftersaleDetail(value,{aftersaleId,orderId}),busy:false,error:''});
    }catch(caught){if(current(stamp,key)&&serial===readSerial.current)setView({scope:key,details:null,busy:false,error:caught.message||'售后详情暂时无法读取，请重新加载。'});}
  }
  useEffect(()=>{
    const stamp=++generation.current,key=scope;uploadLock.current=false;reader.current?.abort();reader.current=null;setFile(null);setDescription('');setUploading(false);setUploadError('');setNotice('');setReadingPercent(null);
    refreshDetails(stamp,key);
    return()=>{generation.current++;readSerial.current++;uploadLock.current=false;reader.current?.abort();reader.current=null;};
  },[scope,api]);
  function chooseFile(event,kind){
    const picked=event.target.files?.[0];event.target.value='';if(!picked||!canUpload||uploadLock.current)return;
    try{aftersaleUploadFile(picked,kind);setFile(picked);setUploadError('');setNotice('');}catch(caught){setFile(null);setUploadError(caught.message);}
  }
  function readData(selected,stamp,key){
    return new Promise((resolve,reject)=>{
      const value=new FileReader();reader.current=value;
      value.onload=()=>{if(reader.current===value)reader.current=null;const result=typeof value.result==='string'?value.result:'';const separator=result.indexOf(',');if(separator<0||!result.slice(separator+1))reject(new Error('无法读取所选文件，请重新选择。'));else resolve(result.slice(separator+1));};
      value.onerror=()=>{if(reader.current===value)reader.current=null;reject(new Error('无法读取所选文件，请重新选择。'));};
      value.onabort=()=>{if(reader.current===value)reader.current=null;reject(new Error('文件读取已取消。'));};
      value.onprogress=event=>{if(current(stamp,key)&&event.lengthComputable)setReadingPercent(Math.round(event.loaded/event.total*100));};
      value.readAsDataURL(selected);
    });
  }
  async function upload(){
    if(uploadLock.current||!canUpload||!file||!details)return;
    const stamp=generation.current,key=scope,selected=file;let sent=false;
    uploadLock.current=true;setUploading(true);setUploadError('');setNotice('');setReadingPercent(0);
    try{
      const info=aftersaleUploadFile(selected);if(description.trim().length>500)throw new Error('凭证说明最多500字。');
      const data=await readData(selected,stamp,key);
      if(!current(stamp,key)||!permission.current)return;
      setReadingPercent(null);sent=true;
      const result=await api(base+'/evidence','POST',{aftersaleId,orderId:details.orderId,kind:info.kind,name:info.name,mimeType:info.mimeType,data,description:description.trim()},{timeoutMs:300000});
      if(!current(stamp,key))return;
      if(localAftersaleEvidence([result?.evidence]).length!==1||result.evidence.kind!==info.kind)throw new Error('上传结果尚未确认，请刷新详情核对。');
      setFile(null);setDescription('');setNotice('凭证已保存在本系统，同事可在本售后详情中查看；尚未提交微信。');await refreshDetails(stamp,key);
    }catch(caught){if(current(stamp,key))setUploadError(caught.message+(sent?' 请先刷新详情核对上传记录。':''));}
    finally{if(current(stamp,key)){uploadLock.current=false;setUploading(false);setReadingPercent(null);}}
  }
  const inScope=view.scope===scope,details=inScope?view.details:null,busy=!inScope||view.busy;
  const evidence=localAftersaleEvidence(details?.evidence),platform=details?.platformEvidence||{};
  const product=details?.product||{},warnings=rows(details?.warnings).map(text).filter(Boolean);
  return <section className="aftersale-detail" aria-label="售后详情">
    <header className="aftersale-detail-heading"><div><h4><FileText size={17}/>售后详情</h4><small>售后单 {aftersaleId}</small></div><div><button type="button" className="button" disabled={busy} onClick={()=>refreshDetails()}><RefreshCw size={14}/>刷新详情</button>{onClose&&<button type="button" className="icon-button" aria-label="收起售后详情" onClick={onClose}><X size={17}/></button>}</div></header>
    {busy&&<p role="status" className="aftersale-detail-muted"><LoaderCircle size={15} className="spin"/>正在读取当前售后单详情…</p>}
    {inScope&&view.error&&<p role="alert" className="aftersale-detail-error"><AlertCircle size={16}/>{view.error}</p>}
    {inScope&&notice&&<p role="status" className="aftersale-detail-success">{notice}</p>}{inScope&&uploadError&&<p role="alert" className="aftersale-detail-error">{uploadError}</p>}
    {details&&<>
      <dl className="aftersale-detail-summary"><div><dt>售后类型</dt><dd>{aftersaleCaseTypeLabel(details.type)}</dd></div><div><dt>平台状态</dt><dd>{aftersaleCaseStatusLabel(details.status)}{aftersaleCaseStatusLabel(details.status)==='待核实'&&text(details.status)&&<small>平台状态码：{details.status}</small>}</dd></div><div><dt>申请金额</dt><dd>{aftersaleDetailMoney(details.amountCents)}</dd></div><div><dt>申请数量</dt><dd>{aftersaleDetailCount(details.count)}</dd></div><div><dt>订单号</dt><dd>{details.orderId}</dd></div><div><dt>售后原因</dt><dd>{text(details.reason)||'平台本次未提供'}</dd></div></dl>
      <ReturnLogistics api={api} cid={cid} scope={scope} aftersaleId={aftersaleId} orderId={details.orderId} initialItems={details.returnLogistics} initialState={details.returnLogisticsState} initialWarnings={details.returnLogisticsWarnings} checkedAt={details.returnLogisticsCheckedAt||details.checkedAt}/>
      <PlatformEvidence platform={platform} api={api} cid={cid} scope={scope}/>
      <section className="aftersale-detail-block"><h5>买家申请说明</h5><p className="aftersale-detail-description">{text(details.buyerDescription)||'平台本次未提供买家申请说明。'}</p>{text(details.merchantReason)&&<><h5>商家原因 / 说明</h5><p className="aftersale-detail-description">{details.merchantReason}</p></>}</section>
      <section className="aftersale-detail-block"><h5>售后商品</h5><strong>{text(product.title)||'平台本次未提供商品名称'}</strong>{text(product.sku)&&<p>规格：{product.sku}</p>}<small>商品ID：{text(product.productId)||'未提供'} · 规格ID：{text(product.skuId)||'未提供'}</small></section>
      <dl className="aftersale-detail-summary"><div><dt>申请时间</dt><dd>{when(details.times?.createdAt)}</dd></div><div><dt>平台更新时间</dt><dd>{when(details.times?.updatedAt)}</dd></div>{count(details.deadlineSeconds)!==null&&<div><dt>剩余处理时长（本次读取时）</dt><dd>{aftersaleRemainingTime(details.deadlineSeconds)}</dd></div>}</dl>
      <section className="aftersale-detail-block"><h5>本系统商家凭证</h5><p className="aftersale-detail-muted">以下为同事保存在本系统的凭证，与上方微信平台记录分开显示。</p>{evidence.length?<div className="aftersale-evidence-grid">{evidence.map(item=><EvidenceMedia key={scope+':'+item.id} api={api} cid={cid} scope={scope} item={item}/>)}</div>:<p className="aftersale-detail-muted">本次未返回保存在本系统的商家凭证。</p>}</section>
      <section className="aftersale-detail-upload"><h5><Upload size={15}/>上传拆包凭证</h5><p className="aftersale-detail-muted">仅保存到本系统，供有权限的同事查看，不会自动提交微信。支持30MB以内的MP4视频或JPG、PNG、WEBP、GIF图片。</p><div className="aftersale-detail-actions"><button type="button" className="button" disabled={!canUpload||uploading} onClick={()=>videoInput.current?.click()}><Video size={15}/>选择拆包视频</button><button type="button" className="button" disabled={!canUpload||uploading} onClick={()=>imageInput.current?.click()}><ImagePlus size={15}/>选择拆包图片</button></div><input ref={videoInput} type="file" accept="video/mp4,.mp4" aria-label="选择拆包视频" hidden onChange={event=>chooseFile(event,'video')}/><input ref={imageInput} type="file" accept="image/jpeg,image/png,image/webp,image/gif,.jpg,.jpeg,.png,.webp,.gif" aria-label="选择拆包图片" hidden onChange={event=>chooseFile(event,'image')}/>
        {file&&<p className="aftersale-detail-file">已选：{file.name} · {(file.size/1024/1024).toFixed(2)}MB <button type="button" disabled={uploading} onClick={()=>setFile(null)}>取消选择</button></p>}
        <label className="aftersale-detail-description-field"><span>凭证说明（选填）</span><textarea value={description} maxLength="500" rows="2" disabled={!canUpload||uploading} onChange={event=>setDescription(event.target.value)} placeholder="例如：收到退货后的拆包过程、商品核对情况"/></label><button type="button" className="button primary" disabled={!canUpload||uploading||!file} onClick={upload}>{uploading?<LoaderCircle size={15} className="spin"/>:<Upload size={15}/>} {uploading?readingPercent===null?'正在上传…':'正在读取文件 '+readingPercent+'%':'上传到本系统'}</button>
        {!canUpload&&<p className="aftersale-detail-muted">当前会话暂不可上传，请核对接管状态和负责人。</p>}
      </section>
      {warnings.length>0&&<ul className="aftersale-detail-warnings">{warnings.map((warning,index)=><li key={index}>{warning}</li>)}</ul>}<small className="aftersale-detail-muted">本次读取时间：{when(details.checkedAt)}</small>
    </>}
  </section>;
}
