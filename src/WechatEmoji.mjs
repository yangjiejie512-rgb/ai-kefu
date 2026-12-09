import React,{useState}from'react';
import {getWechatEmojiArtwork}from'./wechat-emoji-artwork.mjs';

// Only an identified WeChat shortcode selects artwork. Ordinary Unicode stays
// literal chat text; a missing image falls back to the original source token.
export default function WechatEmoji({label,token,ariaHidden=false}){
  const artwork=getWechatEmojiArtwork(typeof token==='string'&&token?token:label),source=artwork?.src;
  const [failedSource,setFailedSource]=useState('');
  const original=typeof token==='string'&&token?token:artwork?.token||'['+label+']';
  const resolvedLabel=artwork?.label||label;
  const shared={title:resolvedLabel+' '+original,'data-wechat-emoji':original,...(ariaHidden?{'aria-hidden':true}:{'aria-label':resolvedLabel})};
  if(!source||failedSource===source)return React.createElement('span',{...shared,className:'wechat-emoji-fallback'},original);
  return React.createElement('img',{...shared,className:'wechat-inline-emoji',src:source,alt:ariaHidden?'':original,draggable:false,loading:'lazy',decoding:'async',referrerPolicy:'no-referrer',onError:()=>setFailedSource(source)});
}
