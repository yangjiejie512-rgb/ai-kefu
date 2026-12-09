import React,{useEffect,useRef,useState} from 'react';
import {Copy,Download,Expand,Quote} from 'lucide-react';
import {copyMessageText,mediaDataUrl,receivedMediaKind} from './message-actions.mjs';
import ImageViewer from './ImageViewer.jsx';
export {default as ImageViewer} from './ImageViewer.jsx';
export {default as ReceivedCard} from './ReceivedCard.jsx';
import './media-viewer.css';

export function ZoomableImage({src,name='聊天图片',className='',compact=false,onError}){
  const [open,setOpen]=useState(false);
  useEffect(()=>setOpen(false),[src]);
  if(compact)return <img src={src} alt={name} onError={onError}/>;
  return <><button className={'chat-image-open '+className} type="button" aria-label={'放大查看 '+name} onClick={()=>setOpen(true)}><img src={src} alt={name} onError={onError}/><span><Expand size={13}/>点击放大</span></button>{open&&<ImageViewer src={src} name={name} onClose={()=>setOpen(false)}/>}</>;
}

export function MessageActions({message,onQuote,disabled=false}){
  const [status,setStatus]=useState(''),timer=useRef();
  useEffect(()=>()=>clearTimeout(timer.current),[]);
  async function copy(){try{await copyMessageText(message);setStatus('已复制');}catch(error){setStatus(error.message);}clearTimeout(timer.current);timer.current=setTimeout(()=>setStatus(''),4000);}
  return <div className="chat-message-actions"><button type="button" aria-label="复制这条消息" onClick={copy}><Copy size={13}/>复制</button>{onQuote&&<button type="button" aria-label="引用这条消息回复" disabled={disabled} onClick={()=>onQuote(message)}><Quote size={13}/>引用回复</button>}{status&&<span className={status==='已复制'?'copied':'copy-error'} role="status">{status}</span>}</div>;
}

export default function BuyerMedia({message,conversationId,api}){
  const kind=receivedMediaKind(message),[value,setValue]=useState(null),[src,setSrc]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[attempt,setAttempt]=useState(0),ref=useRef(),epoch=useRef(0),loading=useRef(false);
  const messageId=message?.id;
  useEffect(()=>{epoch.current++;loading.current=false;setValue(null);setSrc('');setError('');setBusy(false);setAttempt(0);},[conversationId,messageId]);
  useEffect(()=>{
    if(!kind)return;const current=epoch.current;let active=true;
    const load=async()=>{if(loading.current)return;loading.current=true;setBusy(true);setError('');try{const result=await api('/conversations/'+encodeURIComponent(conversationId)+'/messages/'+encodeURIComponent(messageId)+'/media','GET',undefined,{timeoutMs:120000});const url=mediaDataUrl(result);if(active&&epoch.current===current){setValue(result);setSrc(url);}}catch(e){if(active&&epoch.current===current)setError(e.message||'买家附件暂时无法加载。');}finally{if(active&&epoch.current===current){setBusy(false);loading.current=false;}}};
    if(kind==='image'||attempt>0){const observer=kind==='image'&&attempt===0&&typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting)){load();observer.disconnect();}},{rootMargin:'160px'}):null;if(observer&&ref.current)observer.observe(ref.current);else load();return()=>{active=false;observer?.disconnect();};}
    return()=>{active=false;};
  },[api,conversationId,messageId,kind,attempt]);
  if(!kind)return null;
  const name=(typeof value?.name==='string'&&value.name.trim()?value.name:'')||({image:'买家图片',video:'买家视频',file:'买家文件'})[kind];
  return <section ref={ref} className={'buyer-media buyer-media-'+kind} aria-label={name}>{src?(kind==='image'?<ZoomableImage src={src} name={name} onError={()=>{setSrc('');setError('图片解码失败，请重新加载。');}}/>:kind==='video'?<video src={src} controls playsInline preload="metadata" onError={()=>setError('此浏览器暂不能播放该视频，可下载后查看。')}/>:<a className="buyer-file-download" href={src} download={name}><Download size={16}/>下载 {name}</a>):<div className="buyer-media-placeholder"><strong>{name}</strong>{busy?<span role="status">正在加载买家附件…</span>:<button type="button" onClick={()=>setAttempt(previous=>previous+1)}>{error?'重新加载':'加载'+({image:'图片',video:'播放',file:'文件'})[kind]}</button>}</div>}{error&&<p role="alert" className="buyer-media-error">{error}{kind==='image'?' 若微信媒体地址已过期，请让买家重新发送图片。':''}</p>}{src&&kind==='video'&&<a href={src} download={name}>下载视频</a>}{src&&kind==='file'&&/\.bin$/i.test(name)&&<small className="buyer-file-name-note">当前文件未提供可识别的原始文件名；下载后如无法打开，请在微信小店后台查看原文件。</small>}</section>;
}
