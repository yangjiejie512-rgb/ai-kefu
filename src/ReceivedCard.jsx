import React,{useEffect,useRef,useState} from 'react';
import {Copy,Expand,ExternalLink,FileText,ImageOff,RefreshCw} from 'lucide-react';
import {copyMessageText,messageCopyText,mediaDataUrl,receivedCard} from './message-actions.mjs';
import ImageViewer from './ImageViewer.jsx';
import ManualCopyText from './ManualCopyText.jsx';
import ProductDetails from './ProductDetails.jsx';
import './received-product-card.css';

// Separate caches per authenticated client. Only the server resolves message
// identity and shop scope; browser supplied product-image URLs are never used.
const clients=new WeakMap();
function readCached(api,key,path,{retry=false,image=false}={}){
  let cache=clients.get(api);if(!cache){cache={cards:new Map(),images:new Map()};clients.set(api,cache);}
  const entries=image?cache.images:cache.cards,prior=entries.get(key);
  if(prior&&(prior.pending||!retry&&prior.until>Date.now()))return prior.promise;
  if(entries.size>=(image?8:80))entries.delete(entries.keys().next().value);
  const entry={pending:true,until:0,promise:null};
  entry.promise=Promise.resolve().then(()=>image?api(path,'GET',undefined,{timeoutMs:25000}):api(path)).then(result=>{entry.pending=false;entry.until=Date.now()+(image?120000:15000);return result;}).catch(error=>{if(entries.get(key)===entry)entries.delete(key);throw error;});
  entries.set(key,entry);return entry.promise;
}

function ProductPicture({api,accountId,productId,available,title,active=true,pendingVerification=false}){
  const [src,setSrc]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[attempt,setAttempt]=useState(0),[open,setOpen]=useState(false);
  const canRead=active&&typeof api==='function'&&!!accountId&&/^\d{1,32}$/.test(productId||'')&&available!==false;
  useEffect(()=>{
    if(!canRead){setSrc('');setOpen(false);setError('');setBusy(false);return;}let active=true;setBusy(true);setError('');
    readCached(api,accountId+':'+productId,'/wechat/'+encodeURIComponent(accountId)+'/product-thumb/'+encodeURIComponent(productId),{retry:attempt>0,image:true}).then(value=>{
      if(!['image/png','image/jpeg','image/gif','image/webp'].includes(value?.mimeType)||typeof value.data!=='string'||value.data.length>3*1024*1024)throw Error('商品图片格式无效。');
      const url=mediaDataUrl({...value,kind:'image'});if(active)setSrc(url);
    }).catch(e=>{if(active){setSrc('');setError(e.message||'商品图片暂时无法加载。');}}).finally(()=>{if(active)setBusy(false);});
    return()=>{active=false;};
  },[api,accountId,productId,canRead,attempt]);
  return <div className="received-product-photo">{canRead&&src?<button type="button" className="received-product-photo-open" aria-label={'放大查看商品图片 '+title} onClick={()=>setOpen(true)}><img src={src} alt={title+' · 商品主图'} onError={()=>{setSrc('');setError('商品图片解码失败，请重新加载。');}}/><span><Expand size={13}/>查看大图</span></button>:<div className="received-product-photo-empty"><ImageOff size={24}/><span>{busy||pendingVerification?'图片加载中…':error?'图片加载失败':canRead?'正在读取图片':'暂无商品图片'}</span>{!!error&&<button type="button" title={error} onClick={()=>setAttempt(n=>n+1)}>重新加载图片</button>}</div>}{open&&src&&<ImageViewer src={src} name={title+' · 商品图片'} onClose={()=>setOpen(false)}/>}</div>;
}

function CardForMessage({initial,api,conversationId,messageId,message,onOrder,accountId}){
  const [detail,setDetail]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[copied,setCopied]=useState(false),[copying,setCopying]=useState(false),[copyError,setCopyError]=useState(''),[manualCopy,setManualCopy]=useState(false),[notice,setNotice]=useState(''),[longText,setLongText]=useState(false),[visible,setVisible]=useState(false),[detailsOpen,setDetailsOpen]=useState(false);
  const element=useRef(),inFlight=useRef(false),mounted=useRef(false),resolveRef=useRef();
  const value=detail||initial,isProduct=initial.type==='product',canResolve=typeof api==='function'&&!!conversationId&&!!messageId;
  const normalized=receivedCard({meta:{msgType:isProduct?'product_share':'order_share',[isProduct?'productCard':'orderCard']:value}});
  const copyValue=isProduct?messageCopyText({body:message?.body,meta:{msgType:'product_share',card:normalized}}):normalized.id;
  const title=normalized.title||(isProduct?'买家发送的商品':'买家发送的订单'),href=normalized.url?.startsWith('https://')?normalized.url:null;
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>{if(!copied)return;const timer=setTimeout(()=>setCopied(false),2500);return()=>clearTimeout(timer);},[copied]);
  async function copy(){
    if(copying)return;setCopied(false);setCopying(true);setCopyError('');
    try{await copyMessageText(copyValue);if(mounted.current){setCopied(true);setManualCopy(false);}}
    catch{if(mounted.current){setCopyError('浏览器未完成自动复制，请使用下方的手动复制框。');setManualCopy(true);}}
    finally{if(mounted.current)setCopying(false);}
  }
  async function resolve({retry=false,openOrder=false}={}){
    if(inFlight.current||!canResolve)return;inFlight.current=true;setBusy(true);setError('');setNotice('');
    try{
      // Order lookup remains an explicit action. Visible product cards perform
      // only this read operation and never invoke aftersales workflows.
      const result=isProduct?await readCached(api,conversationId+':'+messageId,'/conversations/'+encodeURIComponent(conversationId)+'/messages/'+encodeURIComponent(messageId)+'/card',{retry}):await api('/conversations/'+encodeURIComponent(conversationId)+'/messages/'+encodeURIComponent(messageId)+'/card');
      if(!mounted.current)return;
      const raw=result.card||result,card=receivedCard({meta:{msgType:isProduct?'product_share':'order_share',[isProduct?'productCard':'orderCard']:{...raw,type:initial.type}}});
      if(!card?.id||card.id!==initial.id)throw Error('商品或订单编号与这条消息不一致，请重新加载。');
      setDetail({...raw,...card});
      if(!isProduct&&openOrder){onOrder?.({...raw,...card});setNotice(onOrder?'订单已核实，请在订单信息区继续操作。':'订单编号已核实。');}
    }catch(e){if(mounted.current)setError(e.message||'卡片暂时无法查看，请稍后重试。');}
    finally{if(mounted.current){inFlight.current=false;setBusy(false);}}
  }
  resolveRef.current=resolve;
  useEffect(()=>{
    if(!isProduct)return;
    const show=()=>{setVisible(true);if(canResolve)resolveRef.current();};
    if(typeof IntersectionObserver!=='function'){show();return;}
    const observer=new IntersectionObserver(entries=>{if(entries.some(e=>e.isIntersecting))show();else setVisible(false);},{rootMargin:'160px'});
    if(element.current)observer.observe(element.current);return()=>observer.disconnect();
  },[isProduct,api,conversationId,messageId,canResolve]);
  useEffect(()=>{
    if(!isProduct||!visible||!canResolve)return;
    const timer=setInterval(()=>{if(document.visibilityState!=='hidden')resolveRef.current({retry:true});},60000);
    return()=>clearInterval(timer);
  },[isProduct,visible,canResolve,api,conversationId,messageId]);
  const description=typeof value.description==='string'?value.description.slice(0,4000):'',sku=typeof value.sku==='string'?value.sku.slice(0,100):'';
  const pictureAccount=detail?.accountId||accountId||initial.accountId,statusText=typeof value.statusText==='string'?value.statusText:Number.isSafeInteger(value.status)?value.status===5?'在售商品':'当前非在售商品':'';
  // Incoming cards must finish shop verification before their cover exists in the catalog.
  const pictureAvailable=canResolve?detail?.hasThumbnail===true:value.hasThumbnail;
  return <section ref={element} className={'received-card'+(isProduct?' received-product-card':'')} aria-label={isProduct?'商品卡片预览':'订单卡片'}>
    <div className={isProduct?'received-product-overview':'received-order-overview'}>
      {isProduct&&<ProductPicture key={pictureAccount+':'+normalized.id} api={api} accountId={pictureAccount} productId={normalized.id} available={pictureAvailable} title={title} active={visible} pendingVerification={visible&&canResolve&&!detail&&!error}/>}
      <div className="received-card-information"><small className="received-card-kind">{isProduct?'商品卡片':'订单卡片'}</small><strong>{title}</strong>
        {isProduct&&typeof value.priceText==='string'&&value.priceText&&<span className="received-product-price">{value.priceText}</span>}
        {normalized.id&&<small>{isProduct?'商品ID':'订单号'}：{isProduct?<span>{normalized.id}</span>:<button type="button" className="received-order-number" aria-label="选中订单号手动复制" title="点击后可选中完整订单号，按Ctrl+C复制" onClick={()=>setManualCopy(true)}>{normalized.id}</button>}</small>}
        {isProduct&&sku&&<small>商家编码：{sku}</small>}
        {isProduct&&statusText&&<small>{error?'当前状态未核实 · 上次为'+statusText:!detail?'上次记录：'+statusText:statusText}</small>}
        {isProduct&&detail?.checkedAt&&<small>核验于 {new Date(detail.checkedAt).toLocaleString('zh-CN')}</small>}
        {isProduct&&busy&&<small role="status">正在读取商品资料…</small>}
      </div>
    </div>
    {isProduct&&description&&<div className="received-product-description"><p>{longText?description:description.slice(0,360)}</p>{description.length>360&&<button type="button" onClick={()=>setLongText(v=>!v)}>{longText?'收起商品说明':'展开商品说明'}</button>}</div>}
    <div className="received-card-actions">
      {!isProduct&&canResolve&&<button type="button" disabled={busy} onClick={()=>resolve({openOrder:true})}>{busy?'正在核实…':'查看订单'}</button>}
      {isProduct&&<button type="button" className="received-product-details-button" onClick={()=>setDetailsOpen(true)}><FileText size={14}/>查看商品详情</button>}
      {!isProduct&&href&&<a href={href} target="_blank" rel="noopener noreferrer"><ExternalLink size={14}/>打开买家链接</a>}
      {isProduct&&canResolve&&<button type="button" disabled={busy} onClick={()=>resolve({retry:true})}><RefreshCw size={14}/>{busy?'核验中…':'刷新商品状态'}</button>}
      <button type="button" aria-label={isProduct?'复制商品信息':'复制订单号'} disabled={copying||!copyValue} onClick={copy}><Copy size={13}/>{copying?'正在复制…':copied?'已复制':isProduct?'复制商品信息':'复制订单号'}</button>
    </div>
    {copyError&&<small className="buyer-media-error" role="alert">{copyError}</small>}
    {manualCopy&&copyValue&&<ManualCopyText text={copyValue} label={isProduct?'商品信息':'订单号'} onClose={()=>setManualCopy(false)}/>}
    {notice&&<small role="status">{notice}</small>}{error&&<small className="buyer-media-error" role="alert">{error}</small>}
    {isProduct&&detailsOpen&&<ProductDetails api={api} accountId={pictureAccount} productId={normalized.id} title={title} externalUrl={href} onClose={()=>setDetailsOpen(false)}/>}
  </section>;
}

export default function ReceivedCard(props){
  const initial=props.card?{...props.card,type:props.type||props.card.type}:receivedCard(props.message);
  if(!initial)return null;
  const messageId=props.messageId||props.message?.id||'';
  return <CardForMessage key={[props.conversationId,messageId,initial.type,initial.id].join(':')} {...props} initial={initial} messageId={messageId}/>;
}
