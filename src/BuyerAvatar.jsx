import React,{useEffect,useRef,useState} from 'react';
import {UserRound} from 'lucide-react';
import {mediaDataUrl} from './message-actions.mjs';
import './buyer-avatar.css';

// Only a saved, authenticated workspace avatar can become an image. Platform
// URLs, product pictures and arbitrary received attachments are not avatars.
export default function BuyerAvatar({api,conversation,className='',size}){
  const avatar=conversation?.buyer_avatar,cid=conversation?.id,assetId=avatar?.source==='remark'?avatar.assetId:null;
  const [src,setSrc]=useState(''),[failed,setFailed]=useState(false),element=useRef();
  useEffect(()=>{
    let active=true,started=false;setSrc('');setFailed(false);
    if(!cid||typeof assetId!=='string'||!assetId||typeof api!=='function')return;
    async function load(){
      if(started)return;started=true;
      try{
        const value=await api('/conversations/'+encodeURIComponent(cid)+'/avatar');
        if(value?.source!=='remark'||value.kind!=='image'||!['image/png','image/jpeg','image/gif','image/webp'].includes(value.mimeType)||!Number.isSafeInteger(value.bytes)||value.bytes<1||value.bytes>5*1024*1024)throw new Error('头像资料无效');
        const url=mediaDataUrl(value);if(active)setSrc(url);
      }catch{if(active)setFailed(true);}
    }
    const observer=typeof IntersectionObserver==='undefined'?null:new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting)){load();observer.disconnect();}},{rootMargin:'120px'});
    if(observer&&element.current)observer.observe(element.current);else load();
    return()=>{active=false;observer?.disconnect();};
  },[api,cid,assetId,avatar?.revision]);
  const title=assetId?(failed?'本店备注头像暂时无法读取':'本店备注头像（非微信头像）'):'平台未提供买家头像';
  const dimension=Number.isFinite(size)?Math.min(96,Math.max(20,size)):null;
  return <span ref={element} className={'buyer-avatar buyer-avatar-image '+className} role="img" aria-label={title} title={title} style={dimension?{width:dimension,height:dimension}:undefined}>{src&&!failed?<img src={src} alt="" onError={()=>setFailed(true)}/>:<UserRound size={dimension?Math.round(dimension*.55):18} aria-hidden="true"/>}</span>;
}
